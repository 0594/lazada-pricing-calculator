# -*- coding: utf-8 -*-
import os

from PIL import Image, ImageDraw, ImageFont

BASE = os.path.dirname(os.path.abspath(__file__))
FONT = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", "arialbd.ttf")

SIZE = 256
img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 圆角深蓝底
d.rounded_rectangle([8, 8, SIZE - 8, SIZE - 8], radius=48, fill=(22, 38, 77, 255))

# 橙色价格标签条
d.rounded_rectangle([36, 150, SIZE - 36, 196], radius=14, fill=(255, 138, 0, 255))

# 白色 L
font = ImageFont.truetype(FONT, 132)
d.text((64, 30), "L", font=font, fill=(255, 255, 255, 255))

# 小圆点（小数点/货币暗示）
d.ellipse([176, 168, 196, 188], fill=(22, 38, 77, 255))

img.save(os.path.join(BASE, "app.ico"), sizes=[(256, 256), (64, 64), (48, 48), (32, 32), (16, 16)])
print("icon ok")
