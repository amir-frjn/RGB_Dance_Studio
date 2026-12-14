#pragma once
#include <Arduino.h>

// Supports both independent per-LED timelines and synchronized frames.
constexpr uint8_t MAX_LEDS = 128;
constexpr uint8_t MAX_TRACK_STEPS = 32;
constexpr uint16_t MAX_TOTAL_STEPS = 2048;
constexpr uint8_t MAX_SHARED_FRAMES = 32;

struct Rgb
{
    uint8_t r, g, b;
};

struct LedStep
{
    Rgb color;
    uint32_t ms;
};

struct LedTrack
{
    LedStep steps[MAX_TRACK_STEPS];
    uint8_t count;
    uint32_t totalMs;
};

// In synchronized mode, each frame stores one color for every LED.
struct SharedFrame
{
    Rgb colors[MAX_LEDS];
    uint32_t ms;
};

enum ProgramMode : uint8_t
{
    INDEPENDENT_TIMELINES,
    SYNCHRONIZED_FRAMES
};

enum State : uint8_t
{
    IDLE,
    PLAYING,
    PAUSED
};
