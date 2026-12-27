// Shelly script (Gen3/Gen4, e.g. The Pill): auto-discovers ThermoPro
// TP357/TP357S/TP358/TP359 BLE thermometers and shows each one's temperature
// (degC) and relative humidity (%) as virtual components, created on the fly.
//
// Names and ids are kept in KVS, so they survive reboots and renames:
//   tp357_<mac3>  = "Bedroom"    name of the sensor; created on discovery as
//                                "<model> <mac3>", edit it to rename
//   tp357_slots   = '{"03671A":44,...}'  slot of each sensor, JSON string
//                                (don't edit)
// A new sensor gets slot (last 2 MAC bytes) % slots, probing forward on
// collision, and keeps it from then on:
//   number:(200 + 2*slot)     -> "<name> Temp"      degC
//   number:(200 + 2*slot + 1) -> "<name> RH"        %
//   group:(200 + slot)        -> "<name>"           (CFG.group)
//   text:200                  -> "TP357 battery"    one for all sensors,
//                                e.g. "Bedroom full, Kitchen low" (CFG.battery)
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
  kvsPrefix: "tp357_",  // KVS keys: <prefix><mac3> = name, <prefix>slots
  nameRefreshS: 300,    // re-read names from KVS this often
  maxQueue: 30,     // drop value updates if RPC queue is backed up
  debug: false,
};

// UTF-8 degree sign built from bytes: the Shelly JS engine rejects
// non-ASCII string literals.
let DEG_C = String.fromCharCode(0xc2, 0xb0) + "C";

let BATT = ["low", "half", "full", "?"];
let BATT_NAME = "TP357 battery";

let devs = {};      // mac -> {st: "setup"|"ready"|"fail", ...}
let tp3 = {};       // mac -> true once it advertised a "TP3..." name
let slots = {};     // mac3 tag -> slot, mirrored in KVS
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

function nameKey(dev) { return CFG.kvsPrefix + dev.tag; }
function slotsKey() { return CFG.kvsPrefix + "slots"; }

// Read the sensor's name from KVS; cb(name) or cb(null) if unset.
function loadName(dev, cb) {
  call("KVS.Get", { key: nameKey(dev) }, function (res, err) {
    if (!err && res && typeof res.value === "string" && res.value !== "") {
      return cb(res.value);
    }
    cb(null);
  });
}

function saveName(dev) {
  print("[tp357] KVS " + nameKey(dev) + " = " + dev.label);
  call("KVS.Set", { key: nameKey(dev), value: dev.label });
}

function saveSlots() {
  let v = JSON.stringify(slots);
  if (v.length > 253) print("[tp357] warning: " + slotsKey() + " is too long for KVS");
  // stored as a JSON string: the Shelly UI shows objects as [object Object]
  call("KVS.Set", { key: slotsKey(), value: v }, function (r, e, msg) {
    if (e) print("[tp357] saving " + slotsKey() + " failed: " + msg);
  });
}

function slotOwner(slot) {
  for (let t in slots) if (slots[t] === slot) return t;
  return null;
}

// Use the sensor's saved slot, or find a free one for a new sensor.
function setup(dev) {
  let s = slots[dev.tag];
  if (s !== undefined) return claim(dev, s, null);
  probe(dev, 0);
}

function probe(dev, tries) {
  if (tries >= CFG.slots) {
    dev.st = "fail";
    print("[tp357] no free slot for " + dev.mac);
    return;
  }
  let slot = (dev.slot0 + tries) % CFG.slots;
  let owner = slotOwner(slot);
  if (owner !== null && owner !== dev.tag) return probe(dev, tries + 1);
  call("Number.GetConfig", { id: CFG.idBase + 2 * slot }, function (res, err) {
    if (!err && res) {
      // Existing component: ours if it carries our tag (made by an older
      // version of this script) or our name; otherwise someone else's.
      let n = res.name || "";
      if (n.indexOf(dev.tag) >= 0 || n === dev.label + " Temp") {
        return claim(dev, slot, n);
      }
      return probe(dev, tries + 1);
    }
    claim(dev, slot, null);
  });
}

// Take the slot: save name and slot to KVS, then create/rename components.
function claim(dev, slot, oldName) {
  if (!dev.named) {
    // keep the name an older version gave the existing component
    let sfx = " Temp";
    if (oldName && oldName.length > sfx.length &&
        oldName.slice(oldName.length - sfx.length) === sfx) {
      dev.label = oldName.slice(0, oldName.length - sfx.length);
    }
    dev.named = true;
    saveName(dev);
  }
  if (slots[dev.tag] !== slot) {
    slots[dev.tag] = slot;
    saveSlots();
  }
  dev.slot = slot;
  dev.tid = CFG.idBase + 2 * slot;
  dev.hid = dev.tid + 1;
  apply(dev, function (ok) {
    if (!ok) { dev.st = "fail"; return; }
    dev.st = "ready";
    log(dev.mac + " ready on " + dev.tid + "/" + dev.hid);
    push(dev);
    battPush();
  });
}

// Make sure the sensor's components exist and carry its current name.
function apply(dev, cb) {
  ensureNum(dev.tid, dev.label + " Temp", DEG_C, -40, 70, 0.1, function (ok) {
    if (!ok) return cb(false);
    ensureNum(dev.hid, dev.label + " RH", "%", 0, 100, 1, function (ok2) {
      if (!ok2) return cb(false);
      ensureGroup(dev, function () { cb(true); });
    });
  });
}

function ensureNum(id, name, unit, min, max, step, cb) {
  call("Number.GetConfig", { id: id }, function (res, err) {
    if (!err && res) {
      if (res.name === name) return cb(true);
      return call("Number.SetConfig", { id: id, config: { name: name } },
        function (r, e, msg) {
          if (e) print("[tp357] rename number:" + id + " failed: " + msg);
          else print("[tp357] renamed number:" + id + " -> " + name);
          cb(true);
        });
    }
    call("Virtual.Add", { type: "number", id: id,
      config: numCfg(name, unit, min, max, step) },
      function (r, e, msg) {
        if (e) { print("[tp357] add number:" + id + " failed: " + msg); return cb(false); }
        print("[tp357] added number:" + id + " " + name);
        cb(true);
      });
  });
}

function ensureGroup(dev, cb) {
  if (!CFG.group) return cb();
  let gid = CFG.idBase + dev.slot;
  let members = ["number:" + dev.tid, "number:" + dev.hid];
  call("Group.GetConfig", { id: gid }, function (res, err) {
    if (!err && res) {
      if (res.name !== dev.label) {
        call("Group.SetConfig", { id: gid, config: { name: dev.label } });
      }
      call("Group.Set", { id: gid, value: members });
      return cb();
    }
    call("Virtual.Add", { type: "group", id: gid, config: { name: dev.label } },
      function (r, e, msg) {
        if (e) print("[tp357] add group:" + gid + " failed: " + msg);
        else call("Group.Set", { id: gid, value: members });
        cb();
      });
  });
}

// Pick up names edited in KVS.
function refreshName(dev) {
  loadName(dev, function (name) {
    if (name === null) return saveName(dev);   // key deleted: put it back
    if (name === dev.label) return;
    print("[tp357] " + dev.tag + " renamed to " + name);
    dev.label = name;
    apply(dev, function () {});
    battPush();
  });
}

function refreshNames() {
  for (let mac in devs) {
    if (devs[mac].st === "ready") refreshName(devs[mac]);
  }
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

// Write "<name> <level>, ..." for all sensors, only when it changes.
function battPush() {
  if (!battReady) return;
  let s = "";
  for (let mac in devs) {
    let dev = devs[mac];
    if (dev.b === null || dev.st !== "ready") continue;
    s += (s === "" ? "" : ", ") + dev.label + " " + BATT[dev.b];
  }
  if (s === "" || s === battShown || q.length > CFG.maxQueue) return;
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
      named: false,
    };
    dev.label = model + " " + dev.tag;
    devs[res.addr] = dev;
    print("[tp357] found " + res.addr + " " + v.t + " C " + v.h + "%");
    loadName(dev, function (name) {
      if (name !== null) { dev.label = name; dev.named = true; }
      setup(dev);
    });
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
  BLE.Scanner.start({ duration_ms: BLE.Scanner.INFINITE_SCAN, active: true });
}
battInit();
// Load the saved slots before handling any sensor, so ids stay the same.
call("KVS.Get", { key: slotsKey() }, function (res, err) {
  if (!err && res && res.value) {
    let v = res.value;
    if (typeof v === "string") { try { v = JSON.parse(v); } catch (e) { v = null; } }
    if (v && typeof v === "object") {
      slots = v;
      if (typeof res.value === "object") saveSlots();   // old format: rewrite
    }
  }
  log("slots " + JSON.stringify(slots));
  BLE.Scanner.subscribe(onScan);
  Timer.set(CFG.nameRefreshS * 1000, true, refreshNames);
});
