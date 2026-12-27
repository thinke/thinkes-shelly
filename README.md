# Shelly scripts

Scripts for Shelly Gen3/Gen4 devices, one folder per script in `scripts/`, each with its own README.

| Script | What it does |
| --- | --- |
| [tp357-to-shelly](scripts/tp357-to-shelly/) | Auto-discovers ThermoPro TP357/TP357S/TP358/TP359 BLE thermometers and shows their temperature, humidity and battery level as virtual components. |

## Deploying

```sh
python3 deploy.py http://<shelly-ip> scripts/<name>/<name>.js <script-id> [component-keys-to-delete...]
```

Stops the script slot, optionally deletes virtual components (e.g. `number:200`), uploads the code in 1 KiB chunks and starts it.
