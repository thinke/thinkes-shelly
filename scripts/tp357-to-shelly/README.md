# tp357-to-shelly

This Shelly script (Gen3/Gen4, e.g. The Pill) picks up ThermoPro TP357, TP357S, TP358 and TP359 BLE thermometers automatically. It shows each sensor's temperature and humidity as virtual components, plus one shared text component with every sensor's battery level. The sensors only broadcast, so no pairing is needed.

## Install

From the repository root:

```sh
python3 deploy.py http://<shelly-ip> scripts/tp357-to-shelly/tp357-to-shelly.js <script-id>
```

The script slot `<script-id>` must already exist on the device. You can create it in the Shelly web UI under *Scripts*.

## Virtual components

When the script first sees a sensor, it picks a slot from the sensor's MAC address and saves it in KVS. From then on the sensor always has the same component IDs, also after a reboot, a script restart or a rename.

```
slot = (last 2 MAC bytes as a number) % slots   # move to the next slot if it's taken
```

| Component | ID | Name | Value |
| --- | --- | --- | --- |
| number | `idBase + 2*slot` | `<name> Temp` | °C, −40 … 70, step 0.1 |
| number | `idBase + 2*slot + 1` | `<name> RH` | %, 0 … 100, step 1 |
| group | `idBase + slot` | `<name>` | both numbers (if `group: true`) |
| text | `batteryTextId` | `TP357 battery` | one for all sensors, e.g. `Bedroom full, TP357S 46C6F5 low` (if `battery: true`) |

- **`<name>`:** the sensor's name from KVS (see [Naming sensors](#naming-sensors)). It starts as `<model> <tag>`, e.g. `TP357S 03671A`.
- **`<model>`:** the first word of the sensor's advertised name, e.g. `TP357S`. If the sensor hasn't sent a name, the script uses `TP357`.
- **`<tag>`:** the last 3 bytes of the MAC address in upper-case hex, e.g. `e8:64:5d:03:67:1a` → `03671A`.
- **Updates:** the script only sends a value when it changes. Values aren't saved on the device (`persisted: false`).
- **Battery text:** if `text:<batteryTextId>` already exists with a different name, the script leaves it alone and doesn't show battery levels.

**Component limit:** Shelly devices allow only a few virtual components (10 on The Pill). Each sensor uses 2, or 3 with a group card, and the battery text uses 1. With 10 components that's 4 sensors without group cards, or 3 with them. Set `group: false` to fit more sensors.

## Naming sensors

The script keeps its data in the device's key-value store (KVS):

| KVS key | Value | Who writes it |
| --- | --- | --- |
| `tp357_<tag>` | The sensor's name, e.g. `"Bedroom"` | The script creates it with the default name when it first sees the sensor. You edit it. |
| `tp357_slots` | Each sensor's slot as a JSON string, e.g. `"{\"03671A\":44}"` | The script. Don't edit it. |

To rename a sensor, set its key. In a browser:

```
http://<shelly-ip>/rpc/KVS.Set?key="tp357_03671A"&value="Bedroom"
```

Keep the double quotes, because the value must be JSON. Within `nameRefreshS` seconds (5 minutes by default), or right away after a script restart, the script renames the sensor's Temp, RH and group components and updates the battery text.

- **Undoing a name:** set the key back to the default, e.g. `"TP357S 03671A"`. If you delete the key, the script recreates it with the sensor's current name.
- **Home Assistant:** renaming keeps the component IDs, so Home Assistant keeps the same entities and their history. Their friendly names change to the new names, unless you've already named the entities inside Home Assistant. Entity IDs don't change.
- **Limits:** KVS holds up to 50 keys, and each value can be at most 253 bytes. The script uses one key per sensor plus `tp357_slots`.
- **Source of truth:** the names in KVS win. If you rename one of the script's components in the Shelly UI, the script changes it back to its KVS name the next time it sets the sensor up.
- **Upgrading:** components made by older versions of this script have the tag in their names. The script recognises them once, keeps their IDs and names, and saves both to KVS.

## Configuration

These settings are in the `CFG` object at the top of the script.

| Key | Default | Meaning |
| --- | --- | --- |
| `idBase` | 200 | First number and group component ID |
| `slots` | 50 | Number of sensor slots. The device's component limit is usually lower. |
| `group` | `true` | Also create a group card for each sensor |
| `battery` | `true` | Show all sensors' battery levels in one text component |
| `batteryTextId` | 200 | ID of the battery text component |
| `kvsPrefix` | `"tp357_"` | Prefix of the script's KVS keys |
| `nameRefreshS` | 300 | How often, in seconds, to re-read names from KVS |
| `maxQueue` | 30 | Skip value updates while this many RPC calls are waiting |
| `debug` | `false` | Print extra log lines |

## BLE data format

The thermometers put their readings in the **manufacturer specific data** (AD type `0xFF`) of their advertisements.

### Bytes on air

| Offset | Size | Meaning |
| --- | --- | --- |
| 0 | 1 | `0xC2`, the TP3xx marker |
| 1–2 | 2 | Temperature: signed 16-bit little-endian, 0.1 °C units |
| 3 | 1 | Relative humidity, % |
| 4 | 1 | Battery in bits 0–1 (bits 2–7 unknown) |
| 5 … | varies | Unknown, e.g. `0b 01` on TP357S, `2c` on TP357/TP358 |
| last 6 | 6 | Long form only: the sender's MAC address, byte-reversed |

- **No reading:** `ff ff ff` in place of temperature and humidity means there is no reading. The script skips those packets, and any packet with humidity above 100.
- **Battery:** `byte4 & 0x03` gives a coarse level, not a voltage. `0` is low, `1` half, `2` full, and `3` unknown.
- **Long and short form:** some models (TP357S, TP349) end the packet with the MAC address, and others (TP357, TP358) leave it out. The script accepts a packet if either:
  - its last 6 bytes match the address it came from, or
  - the sender has advertised a name starting with `TP3`.

  This keeps other devices that happen to send `0xC2` first from being picked up.

### What the Shelly scanner reports

`BLE.Scanner` treats the first two bytes as a Bluetooth company ID. It uses them as the key, read as a little-endian `uint16` in hex, and gives the rest of the data as a byte string:

```
res.manufacturer_data = { "<temp low byte>c2": "<temp high byte> <RH> <battery> ..." }
```

| Field | Contents |
| --- | --- |
| key, hex digits 0–1 | Temperature low byte |
| key, hex digits 2–3 | `c2` |
| data[0] | Temperature high byte |
| data[1] | Humidity % |
| data[2] | Battery (bits 0–1) |
| data[3] … | Unknown, then the MAC address reversed (long form) |

### Examples

| Model | Bytes on air | Scanner key / data | Reading |
| --- | --- | --- | --- |
| TP357S (captured 2026-12-27) | `c2 c7 00 29 22 0b 01 1a 67 03 5d 64 e8` | `c7c2` / `00 29 22 0b 01 1a 67 03 5d 64 e8` | `0x00c7` = 199 → 19.9 °C, 41 %, battery full; MAC `e8:64:5d:03:67:1a` |
| TP357S | `c2 ee 00 29 22 0b 01` | `eec2` / `00 29 22 0b 01` | 23.8 °C, 41 %, full (short form) |
| TP357, TP358 | `c2 f1 00 1d 02 2c` | `f1c2` / `00 1d 02 2c` | 24.1 °C, 29 %, full |
| TP59 | `c2 da 00 31 00 2c` | `dac2` / `00 31 00 2c` | 21.8 °C, 49 %, low |
| TP349 | `c2 f8 00 38 22 3b 01 e1 25 4a 74 ad c4` | `f8c2` / `00 38 22 3b 01 e1 25 4a 74 ad c4` | 24.8 °C, 56 %, full; MAC `c4:ad:74:4a:25:e1` |
| (constructed) | `c2 ce ff 55 01 2c` | `cec2` / `ff 55 01 2c` | `0xffce` = −50 → −5.0 °C, 85 %, half |

- The first packet was captured from one of our own sensors. All three of our TP357S sensors send the long form.
- The other real packets come from the [thermopro-ble](https://github.com/Bluetooth-Devices/thermopro-ble) test suite.
- No TP359 packet has been published, so the TP359 format is assumed to be the same.

### Sources

- **Battery bits and test packets:** [ESPHome thermopro_ble](https://esphome.io/components/sensor/thermopro_ble/) and [Bluetooth-Devices/thermopro-ble](https://github.com/Bluetooth-Devices/thermopro-ble). The latter checked the battery bits with a TP357S on a lab power supply.
- **Unknown bytes:** nobody has published what the bytes after the battery byte mean.
