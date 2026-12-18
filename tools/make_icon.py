import subprocess, os
S=1024
def sym(color, box, uid):
    # the symbol exactly as docs/design/Logo.dc.html draws it, in a box of `box` px centred on the canvas
    o=(S-box)/2; k=box/100
    return f'''<g transform="translate({o} {o}) scale({k})">
<defs><clipPath id="{uid}a"><polygon points="77.4,-14.5 18,112.3 -60,112.3 -60,-14.5"/></clipPath>
<clipPath id="{uid}b"><polygon points="82,-12.3 160,-12.3 160,114.5 22.6,114.5"/></clipPath>
<mask id="{uid}m" maskUnits="userSpaceOnUse" x="-20" y="-20" width="140" height="140"><rect x="-20" y="-20" width="140" height="140" fill="#FFFFFF"/><circle cx="50" cy="50" r="10" fill="#000000"/></mask></defs>
<circle cx="50" cy="50" r="40" fill="{color}" clip-path="url(#{uid}a)" mask="url(#{uid}m)"/>
<g transform="translate(-3 6.3)"><circle cx="50" cy="50" r="40" fill="{color}" clip-path="url(#{uid}b)" mask="url(#{uid}m)"/></g></g>'''
VIS = S*72/108   # what a launcher shows of an adaptive icon
BOX = VIS*58/96  # spec: 58 px symbol on a 96 px tile
files = {
  'icon':       f'<rect width="{S}" height="{S}" fill="#111214"/>' + sym('#456BEE', S*58/96, 'i'),
  'background': f'<rect width="{S}" height="{S}" fill="#111214"/>',
  'foreground': sym('#456BEE', BOX, 'f'),
  'monochrome': sym('#FFFFFF', BOX, 'm'),
  'splash':     sym('#456BEE', S, 's'),
}
for k,v in files.items():
    svg=f'<svg xmlns="http://www.w3.org/2000/svg" width="{S}" height="{S}" viewBox="0 0 {S} {S}">{v}</svg>'
    open(f'{k}.html','w').write(f'<html><body style="margin:0;background:transparent">{svg}</body></html>')
    subprocess.run(['google-chrome','--headless=new','--disable-gpu','--no-sandbox','--hide-scrollbars','--default-background-color=00000000',
        f'--window-size={S},{S}', f'--screenshot={os.getcwd()}/{k}.png', f'file://{os.getcwd()}/{k}.html'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
print('BOX', round(BOX), 'of', S)
