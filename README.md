# RGB Dance Controller — modular firmware

The firmware is separated into RGB, web/network, and Arduino sketch modules. The existing `SequenceTypes.h` data definitions are retained.

## Project layout

```text
sketch/
├── sketch.ino          # setup(), loop(), and module coordination
├── rgb.h               # RGB module interface and hardware limits
├── rgb.cpp             # NeoPixel driver, animation engines, validation, playback
├── web.h               # web module interface
├── web.cpp             # HTTP API, static files, AP/STA network and settings
├── SequenceTypes.h     # shared animation data types (unchanged)
└── data/
    ├── index.html
    ├── style.css
    ├── script.js
    └── config.js
```

## Arduino IDE setup

1. Open `sketch/sketch.ino` in Arduino IDE.
2. Install **ArduinoJson 7.x** and **Adafruit NeoPixel** from Library Manager.
3. Select an ESP32-S3 board and a partition layout containing LittleFS.
4. Upload the contents of the `data/` directory to the LittleFS filesystem root. The ESP32 must see `/index.html`, `/style.css`, `/script.js`, and `/config.js`.
5. Upload the sketch.
6. Connect to the `RGB-Dance-Setup` access point (default password: `rgbdance32`) and open `http://setup.io` or `http://192.168.4.1`.

**Arduino sketch-folder naming:** Arduino IDE expects the primary `.ino` file to have the same base name as its containing folder. This package intentionally uses the folder name `sketch` with `sketch.ino`. When renaming the folder, rename `sketch.ino` to the same new base name.

## Module responsibilities

- **RGB (`rgb.h`, `rgb.cpp`)** owns the GPIO1 NeoPixel strip, LED count, independent per-LED timelines, synchronized frames, fade interpolation, payload validation, and pause/resume/stop behavior. The module does not depend on the HTTP server.
- **Web (`web.h`, `web.cpp`)** owns the HTTP server, captive DNS, setup AP/router connection logic, LittleFS settings, static frontend files, and REST endpoint handlers. It calls the RGB module through its public interface.
- **Sketch (`sketch.ino`)** mounts LittleFS, loads the saved LED count, initializes the RGB module, starts the web module, and services both modules in `loop()`.
- **SequenceTypes.h** remains the shared definition of `Rgb`, `LedStep`, `LedTrack`, `SharedFrame`, `ProgramMode`, and `State`.

## Hardware

- WS2812B/NeoPixel DIN -> ESP32-S3 GPIO1.
- LED strip GND and ESP32-S3 GND must share a common ground.
- Use a suitably rated external regulated 5 V supply for the strip; do not power a long strip from the ESP32 3V3 output.
- A 3.3 V-to-5 V logic buffer (for example 74AHCT125 / 74HCT245) is recommended. A 330 Ω series resistor on the data line is commonly used.
- The firmware uses `NEO_GRB + NEO_KHZ800`; adjust the pixel type if your strip requires a different color order or protocol.
![Logo](./schematic.svg)
## Preserved behavior

- Independent timeline mode: each LED has its own steps, durations, and cycle.
- Synchronized frame mode: all LEDs advance together through shared frames.
- Sidebar navigation between LED Studio and Network pages.
- Custom color picker and saved custom palette.
- Browser-local saved programs and local animation preview.
- REST endpoints: `/api/config`, `/api/sequence`, `/api/pause`, `/api/resume`, `/api/stop`, `/api/status`, `/api/network`, `/api/network/ap-config`, `/api/network/connect`, `/api/network/disable-ap`, and `/api/network/ap-mode`.
- The setup AP remains the default at boot. Saved router credentials are not automatically used to start station mode.

## Notes

The ESP32 stores the configured LED count and network credentials in `/settings.json`. Credentials are stored in plain text in LittleFS; use a trusted network and avoid storing credentials you consider highly sensitive. Do not change `LittleFS.begin(false)` to auto-format mode: formatting on mount failure could erase the uploaded frontend and saved settings.

## AI

- AI was used to generate the entire frontend, including index.html, style.css, script.js, and config.js. In other words, the webpage was vibe-coded.
- AI was also used to generate the README file, add comments inside the sketch files, and split the Arduino sketch code into several modules.
