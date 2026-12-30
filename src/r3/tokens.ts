/** Round 3 design tokens. Generated from the handoff design-tokens.json: do not edit values by hand. */

export const K = {
  "night": "#050807",
  "black": "#000000",
  "panel": "#111815B8",
  "panelNoBlur": "#111815F7",
  "glass": "#1C1E2066",
  "glassPill": "#1C201E6B",
  "menu": "#222C27D6",
  "group": "#FFFFFF11",
  "tile": "#FFFFFF17",
  "hairline": "#FFFFFF1A",
  "green": "#2EE592",
  "onGreen": "#04240F",
  "mint": "#7DEBB9",
  "mintLight": "#9FF5CC",
  "orange": "#FF6B47",
  "onOrange": "#2A0A02",
  "orangeText": "#FF9478",
  "amber": "#FFC24A",
  "onAmber": "#2E1D00",
  "amberText": "#FFC766",
  "zoom": "#FFD84A",
  "text": "#FFFFFF",
  "text2": "#9BABA3",
  "textOnCamera": "#FFFFFFDB",
  "paper": "#FBFCFA",
  "ink": "#121916",
  "ink2": "#56615C"
} as const;

export const R = {
  "panel": 40,
  "card": 32,
  "button": 28,
  "list": 28,
  "group": 24,
  "photo": 24,
  "tile": 22,
  "pill": 22,
  "thumb": 11
} as const;

export const S = {
  "side": 16,
  "panelInset": 8,
  "panelText": 28,
  "tileGap": 8,
  "groupPad": 16
} as const;

export const Z = {
  "mainButton": 56,
  "tile": 64,
  "shutter": 72,
  "roundButton": 46,
  "cameraButton": 48,
  "row": 60,
  "settingsRow": 50,
  "thumb": 42,
  "pill": [
    208,
    44
  ],
  "pillScan": [
    226,
    80
  ],
  "pillDirections": [
    206,
    58
  ],
  "minTouch": 48
} as const;

export const TYPE = {
  "onboardingTitle": {
    "fontFamily": "RedHatDisplay-Bold",
    "fontSize": 34,
    "lineHeight": 39,
    "letterSpacing": -0.9
  },
  "pageTitle": {
    "fontFamily": "RedHatDisplay-Bold",
    "fontSize": 34,
    "lineHeight": 40,
    "letterSpacing": -0.9
  },
  "panelTitle": {
    "fontFamily": "RedHatDisplay-Bold",
    "fontSize": 23,
    "lineHeight": 28,
    "letterSpacing": -0.4
  },
  "cardTitle": {
    "fontFamily": "RedHatDisplay-Bold",
    "fontSize": 22,
    "lineHeight": 28,
    "letterSpacing": -0.5
  },
  "section": {
    "fontFamily": "RedHatDisplay-Bold",
    "fontSize": 20,
    "lineHeight": 28,
    "letterSpacing": -0.3
  },
  "number": {
    "fontFamily": "RedHatDisplay-Bold",
    "fontSize": 18,
    "lineHeight": 24,
    "letterSpacing": -0.3
  },
  "barTitle": {
    "fontFamily": "RedHatDisplay-Bold",
    "fontSize": 17,
    "lineHeight": 21,
    "letterSpacing": -0.2
  },
  "spoken": {
    "fontFamily": "RedHatText-SemiBold",
    "fontSize": 20,
    "lineHeight": 26,
    "letterSpacing": -0.2
  },
  "onboardingText": {
    "fontFamily": "RedHatText-Regular",
    "fontSize": 17,
    "lineHeight": 24,
    "letterSpacing": 0
  },
  "mainButton": {
    "fontFamily": "RedHatText-Bold",
    "fontSize": 17,
    "lineHeight": 22,
    "letterSpacing": 0
  },
  "rowTitle": {
    "fontFamily": "RedHatText-SemiBold",
    "fontSize": 16,
    "lineHeight": 20,
    "letterSpacing": -0.1
  },
  "settingsRow": {
    "fontFamily": "RedHatText-Medium",
    "fontSize": 16,
    "lineHeight": 20,
    "letterSpacing": 0
  },
  "subtitle": {
    "fontFamily": "RedHatText-Medium",
    "fontSize": 15,
    "lineHeight": 20,
    "letterSpacing": -0.1
  },
  "rowText": {
    "fontFamily": "RedHatText-Medium",
    "fontSize": 14,
    "lineHeight": 18,
    "letterSpacing": 0
  },
  "pill": {
    "fontFamily": "RedHatText-SemiBold",
    "fontSize": 14,
    "lineHeight": 17,
    "letterSpacing": 0
  },
  "tileLabel": {
    "fontFamily": "RedHatText-SemiBold",
    "fontSize": 13,
    "lineHeight": 16,
    "letterSpacing": 0
  },
  "hint": {
    "fontFamily": "RedHatText-Medium",
    "fontSize": 13,
    "lineHeight": 17,
    "letterSpacing": 0
  }
} as const;

export const SPRING = {
  "pnH": {
    "stiffness": 230,
    "damping": 26
  },
  "pnY": {
    "stiffness": 190,
    "damping": 25
  },
  "c_room": {
    "stiffness": 170,
    "damping": 23
  },
  "mnu": {
    "stiffness": 300,
    "damping": 25
  },
  "ts": {
    "stiffness": 220,
    "damping": 24
  },
  "sy": {
    "stiffness": 260,
    "damping": 25
  },
  "ro": {
    "stiffness": 15,
    "damping": 7.6
  },
  "az": {
    "stiffness": 70,
    "damping": 16
  },
  "el": {
    "stiffness": 70,
    "damping": 16
  },
  "ds": {
    "stiffness": 90,
    "damping": 18
  },
  "ri": {
    "stiffness": 120,
    "damping": 21
  },
  "lv": {
    "stiffness": 95,
    "damping": 18
  },
  "pv": {
    "stiffness": 170,
    "damping": 25
  },
  "rpv": {
    "stiffness": 170,
    "damping": 25
  },
  "msg": {
    "stiffness": 170,
    "damping": 25
  },
  "ga": {
    "stiffness": 150,
    "damping": 23.5
  },
  "gv": {
    "stiffness": 160,
    "damping": 23
  },
  "gx": {
    "stiffness": 190,
    "damping": 26
  },
  "op": {
    "stiffness": 260,
    "damping": 26
  },
  "mo": {
    "stiffness": 210,
    "damping": 26
  },
  "zm": {
    "stiffness": 95,
    "damping": 18.5
  },
  "cm": {
    "stiffness": 130,
    "damping": 22
  },
  "sf": {
    "stiffness": 110,
    "damping": 15
  },
  "hd": {
    "stiffness": 130,
    "damping": 20
  },
  "mvc": {
    "stiffness": 170,
    "damping": 23
  },
  "spw": {
    "stiffness": 2.6,
    "damping": 3.1
  },
  "hsv": {
    "stiffness": 90,
    "damping": 14
  },
  "lq": {
    "stiffness": 30,
    "damping": 10
  },
  "lw": {
    "stiffness": 5,
    "damping": 5
  },
  "la": {
    "stiffness": 26,
    "damping": 9
  },
  "alr": {
    "stiffness": 60,
    "damping": 15
  },
  "gl": {
    "stiffness": 60,
    "damping": 14
  },
  "tor": {
    "stiffness": 90,
    "damping": 17
  },
  "gry": {
    "stiffness": 120,
    "damping": 21
  },
  "va": {
    "stiffness": 420,
    "damping": 26
  },
  "sl": {
    "stiffness": 130,
    "damping": 21
  },
  "st_": {
    "stiffness": 130,
    "damping": 21
  },
  "sk": {
    "stiffness": 130,
    "damping": 21
  },
  "w_voice": {
    "stiffness": 380,
    "damping": 25
  },
  "bk": {
    "stiffness": 260,
    "damping": 24
  },
  "oa": {
    "stiffness": 26,
    "damping": 9.4
  },
  "ozl": {
    "stiffness": 7,
    "damping": 5.4
  },
  "olx": {
    "stiffness": 210,
    "damping": 24
  },
  "obw": {
    "stiffness": 260,
    "damping": 22
  },
  "orr": {
    "stiffness": 26,
    "damping": 9.6
  },
  "orb": {
    "stiffness": 200,
    "damping": 9
  }
} as const;

export const EVENTS = {
  "tap": {
    "files": [
      "tap"
    ],
    "vibrationMs": [
      8
    ]
  },
  "up": {
    "files": [
      "up"
    ],
    "vibrationMs": []
  },
  "tick": {
    "files": [
      "tick"
    ],
    "vibrationMs": [
      3
    ]
  },
  "detent": {
    "files": [
      "detent"
    ],
    "vibrationMs": [
      10
    ]
  },
  "on": {
    "files": [
      "on"
    ],
    "vibrationMs": [
      12
    ]
  },
  "off": {
    "files": [
      "off"
    ],
    "vibrationMs": [
      8
    ]
  },
  "shutter": {
    "files": [
      "shutter"
    ],
    "vibrationMs": [
      14,
      26,
      9
    ]
  },
  "open": {
    "files": [
      "open"
    ],
    "vibrationMs": [
      7
    ]
  },
  "close": {
    "files": [
      "close"
    ],
    "vibrationMs": [
      0,
      80,
      8
    ]
  },
  "start": {
    "files": [
      "start"
    ],
    "vibrationMs": [
      18,
      40,
      28
    ]
  },
  "drop": {
    "files": [
      "drop_1",
      "drop_2",
      "drop_3"
    ],
    "vibrationMs": [
      4
    ]
  },
  "slow": {
    "files": [
      "slow"
    ],
    "vibrationMs": [
      24,
      60,
      24
    ]
  },
  "found": {
    "files": [
      "found"
    ],
    "vibrationMs": [
      46,
      40,
      20,
      40,
      60
    ]
  },
  "near": {
    "files": [
      "near_1_far",
      "near_2",
      "near_3",
      "near_4_close"
    ],
    "vibrationMs": [
      9
    ]
  },
  "arrive": {
    "files": [
      "arrive"
    ],
    "vibrationMs": [
      60,
      40,
      30,
      30,
      80
    ]
  },
  "build": {
    "files": [
      "build"
    ],
    "vibrationMs": [
      10,
      90,
      14,
      80,
      18,
      70,
      24,
      60,
      40
    ]
  },
  "listen": {
    "files": [
      "listen"
    ],
    "vibrationMs": [
      12
    ]
  },
  "done": {
    "files": [
      "done"
    ],
    "vibrationMs": [
      10,
      60,
      18
    ]
  },
  "no": {
    "files": [
      "no"
    ],
    "vibrationMs": [
      18,
      50,
      18
    ]
  },
  "fly": {
    "files": [
      "fly"
    ],
    "vibrationMs": [
      0,
      240,
      12
    ]
  },
  "turn": {
    "files": [
      "turn"
    ],
    "vibrationMs": [
      3
    ]
  }
} as const;

export type SpringName = keyof typeof SPRING;
export type FxName = keyof typeof EVENTS;
export type TypeName = keyof typeof TYPE;
