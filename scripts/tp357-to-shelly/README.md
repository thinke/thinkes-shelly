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
| 4 … n-7 | varies | Other bytes, not used by this script |
| n-6 … n-1 | 6 | The sensor's MAC address, byte-reversed |

- **Temperature:** signed 16-bit little-endian value in units of 0.1 °C (`raw / 10`).
- **Humidity:** one unsigned byte, the percentage itself. The script ignores values above 100.
- **MAC:** the last 6 bytes are the sender's MAC address in reverse byte order. The script only accepts the packet if these bytes match the address it was received from, which filters out other devices that happen to send `0xC2` first.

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
| last 6 bytes of data | MAC address, reversed |

### Examples

| Reading | Bytes on air | Scanner key | data[0], data[1] | Calculation |
| --- | --- | --- | --- | --- |
| 24.2 °C, 30 % | `c2 f2 00 1e …` | `f2c2` | `00 1e` | `0x00f2` = 242 → 24.2 °C; `0x1e` = 30 % |
| −5.0 °C, 85 % | `c2 ce ff 55 …` | `cec2` | `ff 55` | `0xffce` = −50 → −5.0 °C; `0x55` = 85 % |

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

`<tag>` is the last 3 bytes of the MAC in upper-case hex, e.g. `e8:64:5d:03:67:1a` → `03671A`. The script checks for this tag in a component's name to recognise components it created before. Values aren't saved on the device (`persisted: false`), and the script only sends an update when a value changes.

## Configuration

These settings are in the `CFG` object at the top of the script.

| Key | Default | Meaning |
| --- | --- | --- |
| `idBase` | 200 | First virtual component ID |
| `slots` | 50 | Number of sensor slots (IDs 200–299 by default) |
| `group` | `true` | Also create a group card for each sensor |
| `maxQueue` | 30 | Skip value updates while this many RPC calls are waiting |
| `debug` | `false` | Print extra log lines |
