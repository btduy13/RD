"""State shape from a COPY of the DB: voucher types, key sets, money value kinds. Prints no values,
only type names, key names and counts. usage: python -I shape.py <copy.db>"""
import json, sqlite3, sys
from collections import Counter, defaultdict

c = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True)
types = Counter()
keys = defaultdict(Counter)
money_kinds = Counter()  # how amount-like fields are stored
frac = Counter()
for (t, data) in c.execute("select type, data from vouchers"):
    types[t] += 1
    v = json.loads(data)
    for k in v:
        keys[t][k] += 1
    def note(name, x):
        if isinstance(x, bool) or x is None:
            return
        money_kinds[(name, type(x).__name__)] += 1
        if isinstance(x, float) and x != int(x):
            frac[name] += 1
        if isinstance(x, str):
            frac[name + ":string"] += 1
    for f in ("totalAmount", "amount", "vatAmount", "subtotal"):
        if f in v:
            note(f, v[f])
    for e in v.get("entries") or []:
        if isinstance(e, dict) and "amount" in e:
            note("entries[].amount", e["amount"])
    for it in v.get("items") or []:
        if isinstance(it, dict):
            for f in ("qty", "price", "amount"):
                if f in it:
                    note("items[]." + f, it[f])
print("voucher types:", len(types))
for t, n in types.most_common():
    print(f"  {t}: {n} rows, {len(keys[t])} distinct top-level keys")
allkeys = Counter()
for t in keys:
    allkeys.update(keys[t].keys())
print("distinct top-level voucher keys across types:", len(allkeys))
print("keys seen in only one type:", sum(1 for k, n in allkeys.items() if n == 1))
print("money kinds:", dict(money_kinds))
print("fractional or string values:", dict(frac))
meta = [k for (k,) in c.execute("select key from metadata")]
print("metadata keys:", meta)
for tbl in ("products", "partners"):
    kc = Counter()
    n = 0
    for (data,) in c.execute(f"select data from {tbl}"):
        n += 1
        kc.update(json.loads(data).keys())
    print(f"{tbl}: {n} rows, {len(kc)} distinct keys; keys in <1% of rows: {sum(1 for k, m in kc.items() if m < n / 100)}")
