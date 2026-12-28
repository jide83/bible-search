"""Convert the public-domain ASV JSON (scrollmapper/bible_databases) to docs/bible.json."""
import json, re, sys
src = json.load(open(sys.argv[1], encoding="utf-8"))
def name(n):
    n = re.sub(r"^III ", "3 ", n); n = re.sub(r"^II ", "2 ", n); n = re.sub(r"^I ", "1 ", n)
    return {"Revelation of John": "Revelation"}.get(n, n)
def clean(t):
    t = re.sub(r"\s*[\u0590-\u05ff]+(?: [A-Z]+\.)?", "", t)  # Psalm 119 letter headings, attached to the wrong verse in the source
    t = re.sub(r"\[((?:Higgaion\. )?Selah)(?!\])", r"[\1]", t)      # source drops the closing bracket
    return re.sub(r"\s+", " ", t).strip()
books = []
for b in src["books"]:
    chapters = []
    for i, c in enumerate(b["chapters"], 1):
        assert c["chapter"] == i
        assert [v["verse"] for v in c["verses"]] == list(range(1, len(c["verses"]) + 1)), (b["name"], i)
        chapters.append([clean(v["text"]) for v in c["verses"]])
    books.append({"name": name(b["name"]), "chapters": chapters})
assert len(books) == 66 and sum(len(b["chapters"]) for b in books) == 1189
json.dump(books, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
