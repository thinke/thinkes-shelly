# Usage: python3 deploy.py http://<shelly-ip> scripts/<name>/<name>.js <script-id> [component-keys-to-delete...]
import json, sys, urllib.request
H, path, sid = sys.argv[1], sys.argv[2], int(sys.argv[3]); src = open(path, encoding='ascii').read()
def rpc(m, p=None, ok_err=False):
    req = urllib.request.Request(H + "/rpc", data=json.dumps({"id":1,"method":m,"params":p or {}}).encode(), headers={"Content-Type":"application/json"})
    r = json.load(urllib.request.urlopen(req, timeout=15))
    if "error" in r:
        if ok_err: return r["error"]
        raise SystemExit(f"{m}: {r['error']}")
    return r["result"]
rpc("Script.Stop", {"id": sid}, True)
for k in sys.argv[4:]:
    print("delete", k, rpc("Virtual.Delete", {"key": k}, True))
for i in range(0, len(src), 1024):
    rpc("Script.PutCode", {"id": sid, "code": src[i:i+1024], "append": i > 0})
print("start", rpc("Script.Start", {"id": sid}))
