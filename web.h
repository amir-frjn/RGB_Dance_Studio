#pragma once

#include <Arduino.h>

// Read /settings.json from LittleFS and return the configured LED count.
// Call this after LittleFS.begin(...), before rgbBegin(...).
uint16_t webLoadSettings(bool filesystemIsReady);

// Start the setup access point, DNS captive portal, and HTTP server.
void webBegin();

// Service DNS/HTTP clients and deferred Wi-Fi state transitions
void webUpdate();
