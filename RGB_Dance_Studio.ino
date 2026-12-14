#include <LittleFS.h>

#include "rgb.h"
#include "web.h"

void setup()
{
    Serial.begin(115200);
    delay(250);

    Serial.println();
    Serial.println("========================================");
    Serial.println("       RGB Dance Controller");
    Serial.println("========================================");

    // Mount LittleFS without formatting it automatically. A mount failure must
    // never erase the user's uploaded frontend or saved network settings.
    const bool filesystemReady = LittleFS.begin(false);
    if (!filesystemReady)
    {
        Serial.println("[FS] Mount failed; using defaults (settings will not persist)");
    }

    // Load settings before initializing the strip, so its saved LED count is
    // applied from the first hardware initialization.
    const uint16_t configuredLedCount = webLoadSettings(filesystemReady);
    rgbBegin(configuredLedCount);

    // The web module starts the setup AP, captive DNS service, and HTTP server.
    webBegin();
}

void loop()
{
    webUpdate();
    rgbUpdate();
    delay(2);
}
