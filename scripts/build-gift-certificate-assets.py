#!/usr/bin/env python3
"""
Rebuild the two pictures printed on the gift certificate (lib/gift-certificate-assets.ts).

  python3 scripts/build-gift-certificate-assets.py <facility photo> <green logo png>

The photo becomes the panel on the right of the certificate: a tall crop that fades
to white paper on its left edge and darkens toward the bottom, where the redeem-by
date is printed. The logo is trimmed to its artwork. Both are stored inside a
TypeScript file so the certificate can be drawn anywhere the server runs, with no
files to find at run time. Needs Pillow (pip install pillow).
"""
import base64, io, sys
from PIL import Image

photo_path, logo_path = sys.argv[1], sys.argv[2]
W, H = 820, 1040           # the panel is 328 x 416 pt on the page
CROP_LEFT = 0.16           # where the tall crop starts, as a share of the photo's width

photo = Image.open(photo_path).convert("RGB")
crop_w = round(photo.height * W / H)
x0 = min(round(photo.width * CROP_LEFT), photo.width - crop_w)
photo = photo.crop((x0, 0, x0 + crop_w, photo.height)).resize((W, H), Image.LANCZOS)

def smooth(t):  # ease in and out
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)

px = photo.load()
for y in range(H):
    dark = 0.72 * smooth((y / H - 0.62) / 0.38)          # toward the bottom
    for x in range(W):
        show = smooth(x / (W * 0.46))                     # fade in from white on the left
        r, g, b = px[x, y]
        r, g, b = r * (1 - dark) + 6 * dark, g * (1 - dark) + 20 * dark, b * (1 - dark) + 10 * dark
        px[x, y] = (round(255 + (r - 255) * show), round(255 + (g - 255) * show), round(255 + (b - 255) * show))

buf = io.BytesIO()
photo.save(buf, "JPEG", quality=80, optimize=True, progressive=False)
photo_b64 = base64.b64encode(buf.getvalue()).decode()

logo = Image.open(logo_path).convert("RGBA")
logo = logo.crop(logo.getbbox())
logo.thumbnail((440, 440), Image.LANCZOS)
buf = io.BytesIO()
logo.save(buf, "PNG", optimize=True)
logo_b64 = base64.b64encode(buf.getvalue()).decode()

with open("lib/gift-certificate-assets.ts", "w") as f:
    f.write("// The pictures printed on the gift certificate. Built by scripts/build-gift-certificate-assets.py; don't edit by hand.\n")
    f.write(f"/** The facility photo for the right-hand panel ({W}x{H} JPEG, already faded into the paper). */\n")
    f.write(f'export const CERTIFICATE_PHOTO_JPG_BASE64 =\n  "{photo_b64}";\n')
    f.write(f"/** The Tee24 logo in brand green ({logo.width}x{logo.height} PNG, transparent). */\n")
    f.write(f"export const CERTIFICATE_LOGO_SIZE = {{ width: {logo.width}, height: {logo.height} }};\n")
    f.write(f'export const CERTIFICATE_LOGO_PNG_BASE64 =\n  "{logo_b64}";\n')
print("photo", len(photo_b64), "logo", len(logo_b64), logo.size)
photo.save(".scratch/img/panel.jpg") if __import__("os").path.isdir(".scratch/img") else None
