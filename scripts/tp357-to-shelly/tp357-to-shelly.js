// Shelly script (Gen3/Gen4, e.g. The Pill): auto-discovers ThermoPro
// TP357/TP357S/TP358/TP359 BLE thermometers and shows each one's temperature
// (degC) and relative humidity (%) as virtual components, created on the fly.
//
// Component ids are derived from the sensor MAC, so the same sensor always
// lands on the same ids (also after reboot or script restart):
//   slot   = (last 2 MAC bytes) % SLOTS, probing forward on collision
//   number:(200 + 2*slot)     -> "<model> <mac3> Temp"   degC
//   number:(200 + 2*slot + 1) -> "<model> <mac3> RH"     %
//   group:(200 + slot)        -> "<model> <mac3>"        (CFG.group)
//   text:200                  -> "TP357 battery"         one for all sensors,
//                                 e.g. "03671A full, 5D0B12 low" (CFG.battery)
// Existing components are recognised by the MAC tag in their name.
//
// Broadcast format (manufacturer data, no pairing needed):
//   key "f2c2" (company id field; low byte c2 = marker, high byte = temp LSB)
//   data[0] = temp MSB, data[1] = RH %, data[2] bits 0-1 = battery
//   (0 low, 1 half, 2 full, 3 unknown), last 6 bytes = MAC reversed
//   (some models leave the MAC out; see parse())
//   e.g. key f2c2, data 00 1e .. -> 0x00f2 = 242 -> 24.2 degC, 0x1e = 30 %

let CFG = {
  idBase: 200,      // first virtual component id
  slots: 50,        // ids 200..299 -> 50 temp/RH pairs
  group: true,      // also create a group card per sensor
  battery: true,    // one text component listing every sensor's battery
  batteryTextId: 200,
  maxQueue: 30,     // drop value updates if RPC queue is backed up
  debug: false,
};

// UTF-8 degree sign built from bytes: the Shelly JS engine rejects
// non-ASCII string literals.
let DEG_C = String.fromCharCode(0xc2, 0xb0) + "C";

let BATT = ["low", "half", "full", "?"];
let BATT_NAME = "TP357 battery";

let devs = {};
let tp3 = {};       // mac -> true once it advertised a "TP3..." name      // mac -> {st: "new"|"setup"|"ready"|"fail", ...}
let q = [];
let busy = false;
let battReady = false;
let battShown = null;

function log(s) { if (CFG.debug) print("[tp357] " + s); }

// Serialise RPC calls: Shelly scripts allow only a few in flight.
function call(method, params, cb) {
  q.push([method, params, cb]);
  pump();
}
function pump() {
  if (busy || q.length === 0) return;
  busy = true;
  let j = q.splice(0, 1)[0];
  Shelly.call(j[0], j[1], function (res, err, msg) {
    busy = false;
    if (j[2]) j[2](res, err, msg);
    pump();
  });
}

function hex2(n) { return (n < 16 ? "0" : "") + n.toString(16); }

function tagOf(mac) {
  // "e8:64:5d:03:67:1a" -> "03671A"
  return (mac.slice(9, 11) + mac.slice(12, 14) + mac.slice(15, 17)).toUpperCase();
}

function startSlot(mac) {
  return parseInt(mac.slice(12, 14) + mac.slice(15, 17), 16) % CFG.slots;
}

// True if the last 6 bytes of d are the MAC "aa:bb:..:ff" reversed.
function macTail(d, mac) {
  if (d.length < 8) return false;
  let m = "";
  for (let i = 0; i < 6; i++) {
    m += hex2(d.charCodeAt(d.length - 1 - i)) + (i < 5 ? ":" : "");
  }
  return m === mac;
}

// Parse a TP357-family advertisement; returns {t, h, b} or null.
// Long form: data ends with the MAC reversed (TP357S, TP349).
// Short form: no MAC (seen from TP357/TP358); accepted only from a device
// that has advertised a "TP3..." name, so stray 0xC2 data is ignored.
function parse(res) {
  let md = res.manufacturer_data;
  if (!md) return null;
  let mac = res.addr;
  if (res.local_name && res.local_name.indexOf("TP3") === 0) tp3[mac] = true;
  for (let key in md) {
    if (key.length !== 4 || key.slice(2, 4) !== "c2") continue;
    let d = md[key];
    if (d.length < 3) continue;
    if (!macTail(d, mac) && !tp3[mac]) continue;
    let raw = (d.charCodeAt(0) << 8) | parseInt(key.slice(0, 2), 16);
    if (raw & 0x8000) raw -= 0x10000;
    let h = d.charCodeAt(1);
    if (h > 100) return null;   // also catches "no reading" (ff ff ff)
    return { t: raw / 10, h: h, b: d.charCodeAt(2) & 3 };
  }
  return null;
}

function numCfg(name, unit, min, max, step) {
  return {
    name: name, min: min, max: max, persisted: false,
    meta: { ui: { view: "label", unit: unit, step: step } },
  };
}

// Find (or create) the component pair for a sensor, probing slots.
function setup(dev, tries) {
  if (tries >= CFG.slots) {
    dev.st = "fail";
    print("[tp357] no free slot for " + dev.mac);
    return;
  }
  let slot = (dev.slot0 + tries) % CFG.slots;
  let tid = CFG.idBase + 2 * slot;
  let hid = tid + 1;
  call("Number.GetConfig", { id: tid }, function (res, err) {
    if (!err && res) {
      if (res.name && res.name.indexOf(dev.tag) >= 0) {
        return ensureRH(dev, slot, tid, hid);       // ours already
      }
      return setup(dev, tries + 1);                 // taken by something else
    }
    // free: create temperature + humidity (+ group)
    call("Virtual.Add", { type: "number", id: tid,
      config: numCfg(dev.label + " Temp", DEG_C, -40, 70, 0.1) },
      function (r1, e1) {
        if (e1) return setup(dev, tries + 1);
        call("Virtual.Add", { type: "number", id: hid,
          config: numCfg(dev.label + " RH", "%", 0, 100, 1) },
          function (r2, e2) {
            if (e2) {
              print("[tp357] RH create failed for " + dev.mac + ": " + e2);
              dev.st = "fail";
              return;
            }
            print("[tp357] added " + dev.label + " -> number:" + tid + "/" + hid);
            ready(dev, slot, tid, hid);
          });
      });
  });
}

// Temp exists (ours): make sure the RH twin exists too (half-done setup).
function ensureRH(dev, slot, tid, hid) {
  call("Number.GetConfig", { id: hid }, function (res, err) {
    if (!err && res) return ready(dev, slot, tid, hid);
    call("Virtual.Add", { type: "number", id: hid,
      config: numCfg(dev.label + " RH", "%", 0, 100, 1) },
      function (r, e) {
        if (e) { dev.st = "fail"; print("[tp357] RH create failed: " + e); return; }
        ready(dev, slot, tid, hid);
      });
  });
}

function ready(dev, slot, tid, hid) {
  dev.tid = tid; dev.hid = hid; dev.st = "ready";
  log(dev.mac + " ready on " + tid + "/" + hid);
  if (CFG.group) {
    let gid = CFG.idBase + slot;
    call("Virtual.Add", { type: "group", id: gid, config: { name: dev.label } },
      function () {
        // ignore "already exists"; (re)set membership either way
        call("Group.Set", { id: gid,
          value: ["number:" + tid, "number:" + hid] });
      });
  }
  push(dev);
}

function push(dev) {
  if (dev.st !== "ready" || dev.t === null) return;
  if (q.length > CFG.maxQueue) return;
  if (dev.t !== dev.st_t) {
    dev.st_t = dev.t;
    call("Number.Set", { id: dev.tid, value: dev.t });
  }
  if (dev.h !== dev.st_h) {
    dev.st_h = dev.h;
    call("Number.Set", { id: dev.hid, value: dev.h });
  }
}

// Find or create the shared battery text component.
function battInit() {
  if (!CFG.battery) return;
  let id = CFG.batteryTextId;
  call("Text.GetConfig", { id: id }, function (res, err) {
    if (!err && res) {
      if (res.name !== BATT_NAME) {
        print("[tp357] text:" + id + " is in use (" + res.name + "), battery not shown");
        return;
      }
      battReady = true;
      return battPush();
    }
    call("Virtual.Add", { type: "text", id: id, config: {
        name: BATT_NAME, max_len: 255, persisted: false,
        meta: { ui: { view: "label" } } } },
      function (r, e, msg) {
        if (e) { print("[tp357] battery text create failed: " + msg); return; }
        print("[tp357] added battery -> text:" + id);
        battReady = true;
        battPush();
      });
  });
}

// Write "<tag> <level>, ..." for all sensors, only when it changes.
function battPush() {
  if (!battReady) return;
  let s = "";
  for (let mac in devs) {
    let dev = devs[mac];
    if (dev.b === null) continue;
    s += (s === "" ? "" : ", ") + dev.tag + " " + BATT[dev.b];
  }
  if (s === battShown || q.length > CFG.maxQueue) return;
  battShown = s;
  call("Text.Set", { id: CFG.batteryTextId, value: s });
}

function onScan(ev, res) {
  if (ev !== BLE.Scanner.SCAN_RESULT || !res || !res.addr) return;
  let v = parse(res);
  if (!v) return;
  let dev = devs[res.addr];
  if (!dev) {
    let model = (res.local_name && res.local_name.indexOf("TP3") === 0)
      ? res.local_name.split(" ")[0] : "TP357";
    dev = {
      mac: res.addr, tag: tagOf(res.addr), slot0: startSlot(res.addr),
      st: "setup", t: null, h: null, b: null, st_t: null, st_h: null,
    };
    dev.label = model + " " + dev.tag;
    devs[res.addr] = dev;
    print("[tp357] found " + res.addr + " " + v.t + " C " + v.h + "%");
    setup(dev, 0);
  }
  dev.t = v.t;
  dev.h = v.h;
  push(dev);
  if (v.b !== dev.b) {
    dev.b = v.b;
    battPush();
  }
}

if (!BLE.Scanner.isRunning()) {
  BLE.Scanner.Start({ duration_ms: BLE.Scanner.INFINITE_SCAN, active: true });
}
battInit();
BLE.Scanner.Subscribe(onScan);
