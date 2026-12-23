# Draws a stand-in for GSPro's end-of-round scorecard screen as an HTML page, for the card bench.
#
# It is a copy of the A.L. Gustin card in the bay photo of 23 Dec 2026 (the card the kiosk could
# not read): every box and number sits where it was measured on that photo, scaled to the width
# asked for. It is not a GSPro screenshot; the fonts in particular are whatever the browser has.
#
#   python3 make-card.py WIDTH FONT-FAMILY CARD OUT.html      (prints "WIDTH HEIGHT")
#     CARD: solo  = Colin's 81
#           group = Colin, Mike T (71, with birdies) and Jen (115, with a 1, a 10 and an 11)
#           none  = the same screen with no scorecard on it
#   then a picture of the page at exactly that size, e.g. with Chrome:
#     chrome --headless=new --hide-scrollbars --force-device-scale-factor=1 \
#            --window-size=WIDTH,HEIGHT --screenshot=cards/NAME.png file:///.../OUT.html
#
# The pictures in cards/ were made this way on macOS: Helvetica Neue, Avenir Next, Arial Narrow,
# Verdana and Georgia.
import sys
W = int(sys.argv[1]); FONT = sys.argv[2]; CARD = sys.argv[3]; OUT = sys.argv[4]
S = W / 1024
H = round(W * 768 / 1024)   # the photo is 1024 x 768
def px(v): return f"{v*S:.1f}px"
els = []
def box(x1, y1, x2, y2, bg, extra=""):
    els.append(f'<div style="left:{px(x1)};top:{px(y1)};width:{px(x2-x1)};height:{px(y2-y1)};background:{bg};{extra}"></div>')
def text(t, x, y, size, color, weight=700, align="center", font=None):
    # x,y = centre (or left edge when align=left) of the text's line box
    tr = "translate(-50%,-50%)" if align == "center" else "translate(0,-50%)"
    f = f"font-family:{font};" if font else ""
    els.append(f'<span style="left:{px(x)};top:{px(y)};font-size:{px(size)};color:{color};font-weight:{weight};transform:{tr};{f}">{t}</span>')

NAVY, NAVY2, OUTB, INB, WHITE, BLUE, BLACK = "#1a2b52", "#14224a", "#1f4391", "#2f4f8a", "#f7f7f5", "#8fb3ef", "#0b0f1a"
# scene
box(0, 0, 1024, 768, "linear-gradient(#6b6f73,#3c4043)")
# HUD
box(12, 97, 236, 120, "#b5434f"); text("Colin", 18, 108, 15, "#fff", 700, "left"); text("+11", 214, 109, 15, "#fff")
box(12, 122, 236, 143, "#1b2a4d")
for t, x in [("0ft 1", 30), ("0ft 6", 68), ("Green", 137)]: text(t, x, 132, 8, "#dfe6f5", 400)
for i, t in enumerate("1234"): text(t, 181 + i * 12, 132, 8, "#dfe6f5", 400)
box(223, 124, 235, 141, "#b5434f"); text("5", 229, 132, 8, "#fff", 700)
text("GS PRO", 527, 111, 9, "#fff", 800); box(590, 100, 640, 126, "#1b2a4d"); text("0 MPH", 612, 113, 9, "#fff", 400)
box(705, 118, 737, 149, "#2a2a2a", "border:2px solid #e0673c;box-sizing:border-box"); text("IDRA", 721, 133, 8, "#fff", 700)
box(947, 126, 1024, 168, "#1b2a4d"); text("A.L. Gustin Golf", 953, 136, 10, "#fff", 700, "left"); text("Hole 18  Par 4", 953, 157, 8, "#dfe6f5", 400, "left")
if CARD != "none":
    # card
    box(92, 200, 1006, 632, "#f4f3f6")
    box(92, 200, 1006, 262, "#2d5ab6")
    text("A.L. GUSTIN GOLF COURSE", 122, 223, 19, "#fff", 800, "left"); text("Built By: PHNTM2233", 122, 241, 9, "#fff", 700, "left")
    text("GS", 562, 241, 24, "#fff", 900); box(585, 231, 652, 252, "#1b6fe0", "border-radius:6px"); text("PRO", 618, 241, 17, "#fff", 800)
    box(715, 231, 806, 258, "#1d2f6b", "border:1px solid #4da3ff;border-radius:4px;box-sizing:border-box"); text("RATE COURSE", 760, 244, 10, "#fff", 700)
    box(815, 231, 903, 258, "#1d2f6b", "border:1px solid #4da3ff;border-radius:4px;box-sizing:border-box"); text("PLAY AGAIN!", 859, 244, 10, "#fff", 700)
    text("Statistics", 960, 250, 12, "#fff", 400)
    # header rows
    box(92, 262, 1006, 380, NAVY)
    box(574, 262, 608, 380, OUTB); box(920, 262, 953, 380, INB); box(953, 262, 985, 380, NAVY2)
    FX = [273, 310, 346, 381, 417, 452, 487, 522, 556]; BX = [626, 661, 696, 731, 766, 801, 836, 869, 902]
    def row(label, y, front, out, back, inn, tot=None):
        text(label, 102, y, 12.5, "#fff", 700, "left")
        for v, x in zip(front, FX): text(v, x, y, 12.5, "#fff", 700)
        if out is not None: text(out, 591, y, 12.5, "#fff", 700)
        for v, x in zip(back, BX): text(v, x, y, 12.5, "#fff", 700)
        if inn is not None: text(inn, 937, y, 12.5, "#fff", 700)
        if tot is not None: text(tot, 968, y, 12.5, "#fff", 700)
    row("Hole", 273, range(1, 10), "Out", range(10, 19), "In")
    row("Par", 304, [5,3,4,4,3,4,4,4,4], 35, [3,4,5,3,4,4,4,4,4], 35, 70)
    row("Index", 334, [9,17,1,7,11,3,15,5,13], None, [16,8,6,18,4,2,12,10,14], None)
    row("Distance", 365, [459,154,341,357,171,365,279,339,326], 2791, [165,395,499,178,350,336,300,372,369], 2963, 5753)
    # player rows
    par = [5,3,4,4,3,4,4,4,4,3,4,5,3,4,4,4,4,4]
    PLAYERS = [("COLIN", [5,4,4,4,4,4,4,5,5,3,4,5,4,5,5,5,5,6])]
    if CARD == "group": PLAYERS += [("MIKE T", [4,2,3,5,3,4,6,4,4,2,4,7,3,4,3,5,4,4]), ("JEN", [10,8,7,6,5,9,4,5,6,5,6,8,1,7,6,5,11,6])]
    edges_f = [254 + i * 35.55 for i in range(10)]; edges_b = [608 + i * 34.66 for i in range(10)]
    RED = "#c9504a"
    for n, (name, sc) in enumerate(PLAYERS):
        Y1 = 380 + 30 * n; Y2 = Y1 + 30; YC = Y1 + 15
        box(92, Y1, 96, Y2, ["#c0392b", "#2e8b57", "#d4a017"][n]); box(96, Y1, 254, Y2, WHITE); text(name, 102, YC, 11.5, "#2b2b2b", 400, "left")
        els.append(f'<svg style="left:{px(229)};top:{px(Y1 + 8)};width:{px(13)};height:{px(13)}" viewBox="0 0 24 24" fill="none" stroke="#c9c9c9" stroke-width="2"><path d="M3 11 12 3l9 8v10H3z"/><path d="M9 21v-7h6v7"/></svg>')
        for i in range(18):
            e = edges_f if i < 9 else edges_b; j = i % 9; d = sc[i] - par[i]
            bg, fg = (RED, "#fff") if d < 0 else (WHITE, "#2b2b2b") if d == 0 else ((BLUE, "#fff") if d == 1 else (BLACK, "#fff"))
            box(e[j], Y1, e[j + 1], Y2, bg, "border:1px solid #d9d9d9;box-sizing:border-box" if d == 0 else "")
            text(sc[i], (FX + BX)[i], YC, 11.5, fg, 400 if d == 0 else 700)
        f9, b9 = sum(sc[:9]), sum(sc[9:]); tp = f9 + b9 - 70
        box(574, Y1, 608, Y2, OUTB); text(f9, 591, YC, 12.5, "#fff", 700)
        box(920, Y1, 953, Y2, INB); text(b9, 937, YC, 12.5, "#fff", 700)
        box(953, Y1, 985, Y2, WHITE, "border:1px solid #d9d9d9;box-sizing:border-box"); text(f9 + b9, 968, YC, 11.5, "#2b2b2b", 400)
        box(985, Y1, 1006, Y2, WHITE, "border:1px solid #d9d9d9;box-sizing:border-box"); text(("+" if tp > 0 else "") + (str(tp) if tp else "E"), 996, YC, 10.5, "#2b2b2b", 400)
    box(92, 629, 1006, 632, "#2d7de0")
    # settings footer
    box(92, 645, 1006, 712, "#f1efe9"); box(92, 645, 1006, 662, "#1d2f6b"); text("ROUND SETTINGS", 99, 653.5, 9.5, "#fff", 700, "left")
    r1 = [("Game Type: STROKE PLAY", 97), ("Stimp: 9", 245), ("Tees: Yellow 5753yd", 392), ("Pins: Thursday", 539), ("Gimmes: 10", 686), ("Wind: No Wind", 832)]
    r2 = [("Course Type: Medium", 97), ("Firmness: (FW) Firm(G) Med", 245), ("Mulligans: Yes", 392), ("Elevation: Course (801ft)", 539), ("Date: 12/23/2026", 686), ("Play Mode: FORCE REALISTIC", 832)]
    for t, x in r1: text(t, x, 675, 8.6, "#6b6b6b", 400, "left")
    for t, x in r2: text(t, x, 697, 8.6, "#6b6b6b", 400, "left")
html = f"""<!doctype html><meta charset=utf-8><style>
html,body{{margin:0;width:{W}px;height:{H}px;overflow:hidden;background:#222}}
body{{position:relative;font-family:{FONT}}}
div,span,svg{{position:absolute}} span{{white-space:nowrap;line-height:1}}
</style>{''.join(els)}"""
open(OUT, "w").write(html)
print(W, H)
