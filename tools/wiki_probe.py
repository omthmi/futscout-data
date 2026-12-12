import json, re, urllib.request, urllib.parse
UA = {"User-Agent": "FutScoutData/1.0 (https://github.com/omthmi/futscout-data; personal hobby app)"}
for t in ["List of German football transfers summer 2026", "List of Spanish football transfers summer 2026"]:
    q = urllib.parse.urlencode({"action": "parse", "page": t, "prop": "text", "format": "json", "formatversion": "2"})
    h = json.load(urllib.request.urlopen(urllib.request.Request("https://en.wikipedia.org/w/api.php?" + q, headers=UA)))["parse"]["text"]
    i = h.find("In:") if "In:" in h else h.find("<h3")
    print("=====", t, len(h)); print(h[i-1500:i+3500])
