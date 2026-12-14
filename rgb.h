#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include "SequenceTypes.h"

// Hardware and limits shared with the web API.
constexpr uint8_t RGB_DATA_PIN = 1;
constexpr uint16_t RGB_DEFAULT_LED_COUNT = 8;
constexpr uint32_t RGB_MIN_STEP_MS = 50;
constexpr uint32_t RGB_MAX_STEP_MS = 60000;
constexpr size_t RGB_MAX_PROGRAM_NAME = 24;

// Initialize the LED strip after loading its saved LED count.
void rgbBegin(uint16_t count);

// Change the configured LED count and clear the active program.
// Returns false when count is outside the supported range.
bool rgbConfigure(uint16_t count);
uint16_t rgbLedCount();

// Validate and load either an independent or synchronized program.
// On failure, errorMessage points to a static error string.
bool rgbLoadProgram(JsonDocument &document, const char *&errorMessage);

// Playback controls. Return false when the requested transition is invalid.
bool rgbPause();
bool rgbResume();
void rgbStop();
void rgbUpdate();

// Append device/program information to an ArduinoJson document.
void rgbFillDeviceConfig(JsonDocument &document);
void rgbFillStatus(JsonDocument &document);
