# tp357-to-shelly

This Shelly script (Gen3/Gen4, e.g. The Pill) listens for ThermoPro TP357, TP357S, TP358 and TP359 BLE thermometers. For each sensor it finds, it shows the temperature and relative humidity as virtual components. The sensors only broadcast, so no pairing is needed.

## Install

```sh
python3 deploy.py http://<shelly-ip> scripts/tp357-to-shelly/tp357-to-shelly.js <script-id>
```

The script slot `<script-id>` must already exist on the device. You can create it in the Shelly web UI under *Scripts*.

## BLE advertisement format

The thermometers put their readings in the **manufacturer specific data** (AD type `0xFF`) of their advertisements.

### Raw bytes on air

| Offset | Size | Meaning |
| --- | --- | --- |
| 0 | 1 | `0xC2`, the marker that identifies the TP357 family |
| 1 | 1 | Temperature, low byte |
| 2 | 1 | Temperature, high byte |
| 3 | 1 | Relative humidity, % (0–100) |
| 4 | 1 | Battery in bits 0–1; bits 2–7 unknown |
| 5 … | varies | Unknown model-specific bytes, e.g. `2c` on TP357/TP358, `0b 01` on TP357S |
| last 6 | 6 | On some packets: the sensor's MAC address, byte-reversed |

- **Temperature:** signed 16-bit little-endian value in units of 0.1 °C (`raw / 10`). If both temperature bytes and the humidity byte are `ff ff ff`, there is no reading (TP357S sends this sometimes).
- **Humidity:** one unsigned byte, the percentage itself. The script ignores values above 100.
- **Battery:** `byte4 & 0x03` gives a coarse level, not a voltage:

  | Bits | Level |
  | --- | --- |
  | `0` | Low (shown as 1 % by Home Assistant/ESPHome) |
  | `1` | Half (50 %) |
  | `2` | Full (100 %) |
  | `3` | Unknown |

  The script shows these levels in one shared text component (see below).
- **MAC:** the long form ends with the sender's MAC address, byte-reversed. Some models send a short form without it (see the TP357/TP358 examples below). The script accepts a packet if either:
  - its last 6 bytes match the address it was received from, or
  - the sender has advertised a name starting with `TP3`.

  This keeps other devices that happen to send `0xC2` first from being picked up.

  Three TP357S sensors listened to on 2026-12-27 all sent the 13-byte long form, e.g. `c2 c7 00 29 22 0b 01 1a 67 03 5d 64 e8` from `E8:64:5D:03:67:1A` (19.9 °C, 41 %, battery full).

The battery bits and examples come from the open-source decoders in [ESPHome](https://esphome.io/components/sensor/thermopro_ble/) and [Bluetooth-Devices/thermopro-ble](https://github.com/Bluetooth-Devices/thermopro-ble), which uses a TP357S on a lab power supply to verify the battery bits. Nobody has published what the bytes after the battery byte mean.

### What the Shelly scanner reports

Shelly's `BLE.Scanner` treats the first two bytes as a Bluetooth company ID. It reads them as a little-endian `uint16` and gives the rest of the data as a byte string under that key:

```
res.manufacturer_data = { "<company id as 4 hex digits>": "<remaining bytes>" }
```

So for these sensors:

| Field | Contents |
| --- | --- |
| key, hex digits 0–1 | Temperature low byte |
| key, hex digits 2–3 | Always `c2` (the marker) |
| data[0] | Temperature high byte |
| data[1] | Humidity % |
| data[2] | Battery (bits 0–1) |
| data[3] … | Unknown |
| last 6 bytes of data | MAC address, reversed (when present) |

### Examples

These are real packets from the thermopro-ble test suite, shown as the Shelly scanner would report them.

| Model | Bytes on air | Scanner key | data | Temp | RH | Battery |
| --- | --- | --- | --- | --- | --- | --- |
| TP357 | `c2 f1 00 1d 02 2c` | `f1c2` | `00 1d 02 2c` | `0x00f1` = 241 → 24.1 °C | `0x1d` = 29 % | `02 & 3` = 2 → full |
| TP358 | `c2 f1 00 1d 02 2c` | `f1c2` | `00 1d 02 2c` | 24.1 °C | 29 % | full |
| TP357S | `c2 ee 00 29 22 0b 01` | `eec2` | `00 29 22 0b 01` | `0x00ee` = 238 → 23.8 °C | `0x29` = 41 % | `22 & 3` = 2 → full |
| TP59 (low battery) | `c2 da 00 31 00 2c` | `dac2` | `00 31 00 2c` | `0x00da` = 218 → 21.8 °C | `0x31` = 49 % | `00 & 3` = 0 → low |
| TP349 | `c2 f8 00 38 22 3b 01 e1 25 4a 74 ad c4` | `f8c2` | `00 38 22 3b 01 e1 25 4a 74 ad c4` | `0x00f8` = 248 → 24.8 °C | `0x38` = 56 % | `22 & 3` = 2 → full; MAC `c4:ad:74:4a:25:e1` |

And a made-up negative temperature, to show the sign: −5.0 °C is −50 = `0xffce`, so the key is `cec2` and data[0] is `ff`.

No TP359 packet has been published, so its format is assumed to match the others.

The sensor model (`TP357`, `TP358`, …) is taken from the first word of the advertised local name when that name starts with `TP3`. Otherwise the script labels the sensor `TP357`.

## Virtual components

Each sensor gets a fixed slot that comes from its MAC address. The same sensor therefore always ends up on the same component IDs, also after a reboot or a script restart.

```
slot = (last 2 MAC bytes as a number) % slots   # move to the next slot if it's taken
```

| Component | ID | Name | Unit / range |
| --- | --- | --- | --- |
| number | `idBase + 2*slot` | `<model> <tag> Temp` | °C, −40 … 70, step 0.1 |
| number | `idBase + 2*slot + 1` | `<model> <tag> RH` | %, 0 … 100, step 1 |
| group | `idBase + slot` | `<model> <tag>` | contains both numbers (only if `group: true`) |

One extra component is shared by all sensors:

| Component | ID | Name | Value |
| --- | --- | --- | --- |
| text | `batteryTextId` (200) | `TP357 battery` | e.g. `03671A full, 5D0B12 low` (only if `battery: true`) |

The text is only updated when a sensor's battery level changes or a new sensor appears. If `text:200` already exists with a different name, the script leaves it alone and doesn't show battery levels.

Shelly devices allow only a limited number of virtual components (10 on some models). Each sensor uses 2 numbers, or 3 components with a group card. The battery text always uses 1, however many sensors there are.

`<tag>` is the last 3 bytes of the MAC in upper-case hex, e.g. `e8:64:5d:03:67:1a` → `03671A`. The script checks for this tag in a component's name to recognise components it created before. Values aren't saved on the device (`persisted: false`), and the script only sends an update when a value changes.

## Configuration

These settings are in the `CFG` object at the top of the script.

| Key | Default | Meaning |
| --- | --- | --- |
| `idBase` | 200 | First virtual component ID |
| `slots` | 50 | Number of sensor slots (IDs 200–299 by default) |
| `group` | `true` | Also create a group card for each sensor |
| `battery` | `true` | Show all sensors' battery levels in one text component |
| `batteryTextId` | 200 | ID of that text component |
| `maxQueue` | 30 | Skip value updates while this many RPC calls are waiting |
| `debug` | `false` | Print extra log lines |
