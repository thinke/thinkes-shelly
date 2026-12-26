# Shelly scripts

Scripts for Shelly Gen3/Gen4 devices, one file per script in `scripts/`.

| Script | What it does |
| --- | --- |
| [tp357-to-shelly.js](scripts/tp357-to-shelly.js) | Auto-discovers ThermoPro TP357/TP357S/TP358/TP359 BLE thermometers and shows each one's temperature and humidity as virtual components. |

## Deploying

```sh
python3 deploy.py http://<shelly-ip> scripts/<name>.js <script-id> [component-keys-to-delete...]
```

Stops the script slot, optionally deletes virtual components (e.g. `number:200`), uploads the code in 1 KiB chunks and starts it.
