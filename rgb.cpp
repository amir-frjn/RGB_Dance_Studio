#include "rgb.h"

#include <Adafruit_NeoPixel.h>
#include <math.h>
#include <string.h>

namespace
{
    Adafruit_NeoPixel strip(1, RGB_DATA_PIN, NEO_GRB + NEO_KHZ800);

    uint16_t ledCount = RGB_DEFAULT_LED_COUNT;
    LedTrack tracks[MAX_LEDS] = {};
    LedTrack pendingTracks[MAX_LEDS] = {};
    SharedFrame sharedFrames[MAX_SHARED_FRAMES] = {};
    SharedFrame pendingSharedFrames[MAX_SHARED_FRAMES] = {};
    uint8_t sharedFrameCount = 0;
    ProgramMode programMode = INDEPENDENT_TIMELINES;
    Rgb lastColors[MAX_LEDS] = {};
    uint32_t startAt = 0;
    uint32_t pausedAt = 0;
    char programName[RGB_MAX_PROGRAM_NAME + 1] = "";
    State state = IDLE;
    bool fade = true;
    bool stripInitialized = false;

    uint8_t mixChannel(uint8_t a, uint8_t b, float amount)
    {
        return uint8_t(lroundf(float(a) + (int(b) - int(a)) * amount));
    }

    Rgb sampleTrack(const LedTrack &track, uint32_t elapsed)
    {
        if (!track.count || !track.totalMs)
            return {0, 0, 0};

        uint32_t position = elapsed % track.totalMs;
        uint8_t index = 0;
        while (index + 1 < track.count && position >= track.steps[index].ms)
        {
            position -= track.steps[index].ms;
            ++index;
        }

        const LedStep &current = track.steps[index];
        const LedStep &next = track.steps[(index + 1) % track.count];
        const float progress = float(position) / float(current.ms);
        float amount = 0.0f;

        if (fade && progress > 0.55f)
        {
            const float t = (progress - 0.55f) / 0.45f;
            amount = t * t * (3.0f - 2.0f * t);
        }

        return {
            mixChannel(current.color.r, next.color.r, amount),
            mixChannel(current.color.g, next.color.g, amount),
            mixChannel(current.color.b, next.color.b, amount)};
    }

    Rgb sampleSharedLed(uint16_t led, uint32_t elapsed)
    {
        if (!sharedFrameCount)
            return {0, 0, 0};

        uint32_t cycleMs = 0;
        for (uint8_t i = 0; i < sharedFrameCount; ++i)
            cycleMs += sharedFrames[i].ms;
        if (!cycleMs)
            return {0, 0, 0};

        uint32_t position = elapsed % cycleMs;
        uint8_t index = 0;
        while (index + 1 < sharedFrameCount && position >= sharedFrames[index].ms)
        {
            position -= sharedFrames[index].ms;
            ++index;
        }

        const SharedFrame &current = sharedFrames[index];
        const SharedFrame &next = sharedFrames[(index + 1) % sharedFrameCount];
        const float progress = float(position) / float(current.ms);
        float amount = 0.0f;
        if (fade && progress > 0.55f)
        {
            const float t = (progress - 0.55f) / 0.45f;
            amount = t * t * (3.0f - 2.0f * t);
        }

        const Rgb a = current.colors[led];
        const Rgb b = next.colors[led];
        return {
            mixChannel(a.r, b.r, amount),
            mixChannel(a.g, b.g, amount),
            mixChannel(a.b, b.b, amount)};
    }

    void clearProgramState()
    {
        state = IDLE;
        memset(tracks, 0, sizeof(tracks));
        memset(sharedFrames, 0, sizeof(sharedFrames));
        sharedFrameCount = 0;
        programMode = INDEPENDENT_TIMELINES;
        programName[0] = '\0';
        memset(lastColors, 0, sizeof(lastColors));
    }
} // namespace

void rgbBegin(uint16_t count)
{
    if (count < 1 || count > MAX_LEDS)
        count = RGB_DEFAULT_LED_COUNT;
    ledCount = count;

    strip.updateLength(ledCount);
    strip.begin();
    strip.clear();
    strip.show();
    stripInitialized = true;
    clearProgramState();

    Serial.printf("[LED] Data GPIO: %u | LED count: %u (max %u)\n",
                  RGB_DATA_PIN, ledCount, MAX_LEDS);
}

bool rgbConfigure(uint16_t count)
{
    if (count < 1 || count > MAX_LEDS || !stripInitialized)
        return false;

    clearProgramState();
    ledCount = count;
    strip.updateLength(ledCount);
    strip.clear();
    strip.show();
    return true;
}

uint16_t rgbLedCount()
{
    return ledCount;
}

bool rgbLoadProgram(JsonDocument &doc, const char *&errorMessage)
{
    errorMessage = nullptr;

    if (!doc["name"].is<const char *>() || !doc["fade"].is<bool>() ||
        !doc["ledCount"].is<int>() || !doc["mode"].is<const char *>())
    {
        errorMessage = "Expected name, fade, mode and ledCount";
        return false;
    }

    const char *name = doc["name"].as<const char *>();
    const char *mode = doc["mode"].as<const char *>();
    const size_t nameLength = strlen(name);
    const int payloadLedCount = doc["ledCount"].as<int>();

    if (!nameLength || nameLength > RGB_MAX_PROGRAM_NAME)
    {
        errorMessage = "Program name must contain 1 to 24 characters";
        return false;
    }
    if (payloadLedCount != int(ledCount))
    {
        errorMessage = "Program LED count differs from configured strip; refresh device settings";
        return false;
    }

    // Parse into temporary buffers. The currently playing program is only
    // replaced after the complete incoming program has passed validation.
    memset(pendingTracks, 0, sizeof(pendingTracks));
    memset(pendingSharedFrames, 0, sizeof(pendingSharedFrames));

    if (strcmp(mode, "independent") == 0)
    {
        if (!doc["leds"].is<JsonArray>())
        {
            errorMessage = "Independent mode requires an leds array containing one track per LED";
            return false;
        }

        JsonArray inputTracks = doc["leds"].as<JsonArray>();
        if (inputTracks.size() != ledCount)
        {
            errorMessage = "Independent mode requires exactly one track per configured LED";
            return false;
        }

        uint16_t totalSteps = 0;
        for (uint16_t led = 0; led < ledCount; ++led)
        {
            JsonObject trackObject = inputTracks[led].as<JsonObject>();
            if (!trackObject["steps"].is<JsonArray>())
            {
                errorMessage = "Each independent LED track must contain its own steps array";
                return false;
            }

            JsonArray inputSteps = trackObject["steps"].as<JsonArray>();
            if (!inputSteps.size() || inputSteps.size() > MAX_TRACK_STEPS)
            {
                errorMessage = "Each LED must have 1 to 32 independent steps";
                return false;
            }

            totalSteps += inputSteps.size();
            if (totalSteps > MAX_TOTAL_STEPS)
            {
                errorMessage = "Program exceeds the total step limit";
                return false;
            }

            LedTrack &target = pendingTracks[led];
            target.count = uint8_t(inputSteps.size());
            target.totalMs = 0;

            for (uint8_t stepIndex = 0; stepIndex < target.count; ++stepIndex)
            {
                JsonObject step = inputSteps[stepIndex].as<JsonObject>();
                if (!step["r"].is<int>() || !step["g"].is<int>() ||
                    !step["b"].is<int>() || !step["ms"].is<int>())
                {
                    errorMessage = "Every independent step needs integer r, g, b and ms fields";
                    return false;
                }

                const int r = step["r"].as<int>();
                const int g = step["g"].as<int>();
                const int b = step["b"].as<int>();
                const int duration = step["ms"].as<int>();

                if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255)
                {
                    errorMessage = "RGB values must be between 0 and 255";
                    return false;
                }
                if (duration < int(RGB_MIN_STEP_MS) || duration > int(RGB_MAX_STEP_MS))
                {
                    errorMessage = "Step duration must be between 50 and 60000 ms";
                    return false;
                }

                target.steps[stepIndex].color = {uint8_t(r), uint8_t(g), uint8_t(b)};
                target.steps[stepIndex].ms = uint32_t(duration);
                target.totalMs += uint32_t(duration);
            }
        }

        memcpy(tracks, pendingTracks, sizeof(tracks));
        memset(sharedFrames, 0, sizeof(sharedFrames));
        sharedFrameCount = 0;
        programMode = INDEPENDENT_TIMELINES;
    }
    else if (strcmp(mode, "shared") == 0)
    {
        if (!doc["frames"].is<JsonArray>())
        {
            errorMessage = "Synchronized mode requires a frames array";
            return false;
        }

        JsonArray inputFrames = doc["frames"].as<JsonArray>();
        if (!inputFrames.size() || inputFrames.size() > MAX_SHARED_FRAMES)
        {
            errorMessage = "Synchronized mode requires 1 to 32 frames";
            return false;
        }
        if (uint32_t(inputFrames.size()) * uint32_t(ledCount) > MAX_TOTAL_STEPS)
        {
            errorMessage = "Synchronized frame count times LED count exceeds the total color-entry limit";
            return false;
        }

        const uint8_t parsedCount = uint8_t(inputFrames.size());
        for (uint8_t frameIndex = 0; frameIndex < parsedCount; ++frameIndex)
        {
            JsonObject frame = inputFrames[frameIndex].as<JsonObject>();
            if (!frame["ms"].is<int>() || !frame["leds"].is<JsonArray>())
            {
                errorMessage = "Each synchronized frame needs an integer ms and an leds color array";
                return false;
            }

            const int duration = frame["ms"].as<int>();
            if (duration < int(RGB_MIN_STEP_MS) || duration > int(RGB_MAX_STEP_MS))
            {
                errorMessage = "Frame duration must be between 50 and 60000 ms";
                return false;
            }

            JsonArray colors = frame["leds"].as<JsonArray>();
            if (colors.size() != ledCount)
            {
                errorMessage = "Every synchronized frame must define one color for every configured LED";
                return false;
            }

            pendingSharedFrames[frameIndex].ms = uint32_t(duration);
            for (uint16_t led = 0; led < ledCount; ++led)
            {
                JsonObject color = colors[led].as<JsonObject>();
                if (!color["r"].is<int>() || !color["g"].is<int>() || !color["b"].is<int>())
                {
                    errorMessage = "Each frame LED color needs integer r, g and b values";
                    return false;
                }

                const int r = color["r"].as<int>();
                const int g = color["g"].as<int>();
                const int b = color["b"].as<int>();
                if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255)
                {
                    errorMessage = "RGB values must be between 0 and 255";
                    return false;
                }
                pendingSharedFrames[frameIndex].colors[led] = {uint8_t(r), uint8_t(g), uint8_t(b)};
            }
        }

        memcpy(sharedFrames, pendingSharedFrames, sizeof(sharedFrames));
        sharedFrameCount = parsedCount;
        programMode = SYNCHRONIZED_FRAMES;
        memset(tracks, 0, sizeof(tracks));
    }
    else
    {
        errorMessage = "mode must be either independent or shared";
        return false;
    }

    strncpy(programName, name, sizeof(programName) - 1);
    programName[sizeof(programName) - 1] = '\0';
    fade = doc["fade"].as<bool>();
    startAt = millis();
    state = PLAYING;
    strip.clear();
    strip.show();
    memset(lastColors, 0, sizeof(lastColors));
    rgbUpdate();
    return true;
}

bool rgbPause()
{
    if (state != PLAYING)
        return false;
    pausedAt = millis();
    state = PAUSED;
    return true;
}

bool rgbResume()
{
    if (state != PAUSED)
        return false;
    startAt += millis() - pausedAt;
    state = PLAYING;
    return true;
}

void rgbStop()
{
    clearProgramState();
    strip.clear();
    strip.show();
}

void rgbUpdate()
{
    if (state != PLAYING)
        return;

    const uint32_t elapsed = millis() - startAt;
    bool changed = false;
    for (uint16_t i = 0; i < ledCount; ++i)
    {
        const Rgb color = programMode == SYNCHRONIZED_FRAMES
                              ? sampleSharedLed(i, elapsed)
                              : sampleTrack(tracks[i], elapsed);

        if (color.r != lastColors[i].r || color.g != lastColors[i].g || color.b != lastColors[i].b)
        {
            strip.setPixelColor(i, strip.Color(color.r, color.g, color.b));
            lastColors[i] = color;
            changed = true;
        }
    }
    if (changed)
        strip.show();
}

void rgbFillDeviceConfig(JsonDocument &doc)
{
    doc["ledCount"] = ledCount;
    doc["maxLedCount"] = MAX_LEDS;
    doc["maxTrackSteps"] = MAX_TRACK_STEPS;
    doc["maxSharedFrames"] = MAX_SHARED_FRAMES;
    doc["maxTotalSteps"] = MAX_TOTAL_STEPS;
    doc["minStepMs"] = RGB_MIN_STEP_MS;
    doc["maxStepMs"] = RGB_MAX_STEP_MS;
}

void rgbFillStatus(JsonDocument &doc)
{
    doc["state"] = state == PLAYING ? "playing" : state == PAUSED ? "paused"
                                                                  : "idle";
    doc["name"] = programName;
    doc["ledCount"] = ledCount;
    doc["mode"] = programMode == SYNCHRONIZED_FRAMES ? "shared" : "independent";
    doc["frameCount"] = sharedFrameCount;

    JsonArray counts = doc["trackStepCounts"].to<JsonArray>();
    for (uint16_t i = 0; i < ledCount; ++i)
    {
        counts.add(programMode == SYNCHRONIZED_FRAMES ? sharedFrameCount : tracks[i].count);
    }
}
