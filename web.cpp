#include "web.h"

#include <WiFi.h>
#include <DNSServer.h>
#include <WebServer.h>
#include <LittleFS.h>
#include <ArduinoJson.h>
#include <string.h>

#include "rgb.h"

namespace
{
    constexpr uint16_t HTTP_PORT = 80;
    constexpr uint16_t DNS_PORT = 53;
    constexpr size_t MAX_BODY = 96 * 1024;
    constexpr uint32_t STA_CONNECT_TIMEOUT_MS = 20000;
    constexpr uint32_t STA_RETRY_MS = 10000;

    const IPAddress AP_IP(192, 168, 4, 1);
    const IPAddress AP_GATEWAY(192, 168, 4, 1);
    const IPAddress AP_SUBNET(255, 255, 255, 0);
    const char *DEFAULT_AP_SSID = "RGB-Dance-Setup";
    const char *DEFAULT_AP_PASSWORD = "rgbdance32";

    WebServer server(HTTP_PORT);
    DNSServer dnsServer;

    char apSsid[33] = "RGB-Dance-Setup";
    char apPassword[64] = "rgbdance32";
    char staSsid[33] = "";
    char staPassword[64] = "";

    bool filesystemReady = false;
    bool apEnabled = false;
    bool staRequested = false; // Router mode is not auto-started: AP remains the default.
    bool staConnecting = false;
    bool staConnectedLast = false;
    uint32_t staAttemptStartedAt = 0;
    uint32_t staRetryAt = 0;
    char networkError[96] = "";

    bool pendingApRestart = false;
    bool pendingDisableAp = false;
    bool pendingApOnly = false;
    uint32_t pendingNetworkActionAt = 0;

    void copyText(char *destination, size_t capacity, const char *source)
    {
        if (!capacity)
            return;
        if (!source)
            source = "";
        strncpy(destination, source, capacity - 1);
        destination[capacity - 1] = '\0';
    }

    void sendJsonDocument(int code, JsonDocument &doc)
    {
        String body;
        serializeJson(doc, body);
        server.sendHeader("Cache-Control", "no-store");
        server.send(code, "application/json; charset=utf-8", body);
    }

    void error(int code, const char *message)
    {
        JsonDocument doc;
        doc["ok"] = false;
        doc["error"] = message;
        sendJsonDocument(code, doc);
    }

    void reply(const char *value)
    {
        JsonDocument doc;
        doc["ok"] = true;
        doc["state"] = value;
        sendJsonDocument(200, doc);
    }

    bool requestJson(JsonDocument &doc)
    {
        if (!server.hasArg("plain"))
        {
            error(400, "Missing JSON request body");
            return false;
        }

        String body = server.arg("plain");
        if (!body.length() || body.length() > MAX_BODY)
        {
            error(413, "Invalid or oversized JSON request body");
            return false;
        }

        DeserializationError parseError = deserializeJson(doc, body);
        if (parseError)
        {
            error(400, "Invalid JSON");
            return false;
        }
        if (!doc.is<JsonObject>())
        {
            error(422, "JSON root must be an object");
            return false;
        }
        return true;
    }

    void saveSettings()
    {
        if (!filesystemReady)
            return;

        JsonDocument doc;
        doc["ledCount"] = rgbLedCount();
        doc["apSsid"] = apSsid;
        doc["apPassword"] = apPassword;
        doc["staSsid"] = staSsid;
        doc["staPassword"] = staPassword;

        File file = LittleFS.open("/settings.json", "w");
        if (!file)
        {
            Serial.println("[FS] Could not write /settings.json");
            return;
        }
        serializeJson(doc, file);
        file.close();
    }

    bool startAccessPoint(bool restart = false)
    {
        if (restart && apEnabled)
        {
            dnsServer.stop();
            WiFi.softAPdisconnect(false);
            apEnabled = false;
            delay(100);
        }

        WiFi.mode(staRequested ? WIFI_AP_STA : WIFI_AP);
        WiFi.softAPConfig(AP_IP, AP_GATEWAY, AP_SUBNET);

        const bool ok = WiFi.softAP(apSsid, apPassword, 1, false, 4);
        if (!ok)
        {
            Serial.println("[WiFi] Failed to start setup AP");
            return false;
        }

        apEnabled = true;
        dnsServer.setErrorReplyCode(DNSReplyCode::NoError);
        dnsServer.start(DNS_PORT, "*", AP_IP);

        Serial.println("[WiFi] Setup AP enabled");
        Serial.printf("[WiFi] AP SSID: %s\n", apSsid);
        Serial.printf("[WiFi] AP IP: %s\n", WiFi.softAPIP().toString().c_str());
        return true;
    }

    void switchToApOnly()
    {
        pendingApOnly = false;
        staRequested = false;
        staConnecting = false;
        staConnectedLast = false;
        networkError[0] = '\0';
        WiFi.disconnect(false, false);
        dnsServer.stop();
        if (apEnabled)
            WiFi.softAPdisconnect(false);
        apEnabled = false;
        WiFi.mode(WIFI_AP);
        startAccessPoint(false);
        Serial.println("[WiFi] AP-only mode selected");
    }

    void disableSetupAp()
    {
        pendingDisableAp = false;
        if (WiFi.status() != WL_CONNECTED)
            return;

        dnsServer.stop();
        WiFi.softAPdisconnect(false);
        apEnabled = false;
        WiFi.mode(WIFI_STA);
        Serial.println("[WiFi] Setup AP disabled; client mode remains active");
        Serial.print("[WiFi] Router IP: ");
        Serial.println(WiFi.localIP());
    }

    void restartSetupAp()
    {
        pendingApRestart = false;
        startAccessPoint(true);
    }

    void updateNetworkState()
    {
        const uint32_t now = millis();
        const bool connected = WiFi.status() == WL_CONNECTED;

        if (connected)
        {
            if (!staConnectedLast)
            {
                Serial.println("[WiFi] Router connection established");
                Serial.print("[WiFi] Local IP: http://");
                Serial.println(WiFi.localIP());
                networkError[0] = '\0';
            }
            staConnectedLast = true;
            staConnecting = false;
        }
        else
        {
            if (staConnectedLast)
            {
                Serial.println("[WiFi] Router connection lost");
                staConnectedLast = false;
                staConnecting = false;
                if (!apEnabled)
                {
                    Serial.println("[WiFi] Restoring setup AP for recovery");
                    startAccessPoint(false);
                }
                staRetryAt = now + 1000;
            }

            if (staConnecting && now - staAttemptStartedAt >= STA_CONNECT_TIMEOUT_MS)
            {
                staConnecting = false;
                copyText(networkError, sizeof(networkError), "Connection timed out; setup AP is still available");
                WiFi.disconnect(false, false);
                staRetryAt = now + STA_RETRY_MS;
                Serial.println("[WiFi] Router connection timed out; AP remains enabled");
            }

            if (staRequested && !staConnecting && now >= staRetryAt)
            {
                if (!apEnabled)
                    startAccessPoint(false);
                WiFi.mode(WIFI_AP_STA);
                WiFi.begin(staSsid, staPassword);
                staConnecting = true;
                staAttemptStartedAt = now;
                Serial.println("[WiFi] Retrying router connection; setup AP remains available");
            }
        }
    }

    // ------------------------------------------------------------
    // HTTP handlers: device and animation API
    // ------------------------------------------------------------
    void getDeviceConfig()
    {
        JsonDocument doc;
        rgbFillDeviceConfig(doc);
        sendJsonDocument(200, doc);
    }

    void setDeviceConfig()
    {
        JsonDocument doc;
        if (!requestJson(doc))
            return;

        if (!doc["ledCount"].is<int>())
        {
            error(422, "ledCount must be an integer");
            return;
        }

        const int requested = doc["ledCount"].as<int>();
        if (requested < 1 || requested > MAX_LEDS)
        {
            error(422, "ledCount must be between 1 and 128");
            return;
        }

        if (requested != int(rgbLedCount()))
        {
            if (!rgbConfigure(uint16_t(requested)))
            {
                error(500, "Could not reconfigure the LED strip");
                return;
            }
            saveSettings();
        }

        JsonDocument response;
        response["ok"] = true;
        response["ledCount"] = rgbLedCount();
        sendJsonDocument(200, response);
    }

    void uploadProgram()
    {
        JsonDocument doc;
        if (!requestJson(doc))
            return;

        const char *validationError = nullptr;
        if (!rgbLoadProgram(doc, validationError))
        {
            error(422, validationError ? validationError : "Invalid program");
            return;
        }

        JsonDocument response;
        response["ok"] = true;
        response["state"] = "playing";
        response["mode"] = doc["mode"].as<const char *>();
        sendJsonDocument(200, response);
    }

    void pauseProgram()
    {
        if (!rgbPause())
        {
            error(409, "Program is not playing");
            return;
        }
        reply("paused");
    }

    void resumeProgram()
    {
        if (!rgbResume())
        {
            error(409, "Program is not paused");
            return;
        }
        reply("playing");
    }

    void stopProgram()
    {
        rgbStop();
        reply("idle");
    }

    void status()
    {
        JsonDocument doc;
        rgbFillStatus(doc);
        sendJsonDocument(200, doc);
    }

    // ------------------------------------------------------------
    // HTTP handlers: network API
    // ------------------------------------------------------------
    void connectToRouter()
    {
        JsonDocument doc;
        if (!requestJson(doc))
            return;

        if (!doc["ssid"].is<const char *>())
        {
            error(422, "Router SSID is required");
            return;
        }

        const char *requestedSsid = doc["ssid"].as<const char *>();
        const char *requestedPassword = doc["password"] | "";
        if (strlen(requestedSsid) < 1 || strlen(requestedSsid) > 32 || strlen(requestedPassword) > 63)
        {
            error(422, "SSID must be 1-32 characters and password at most 63 characters");
            return;
        }

        copyText(staSsid, sizeof(staSsid), requestedSsid);
        copyText(staPassword, sizeof(staPassword), requestedPassword);
        saveSettings();

        staRequested = true;
        staConnecting = true;
        staAttemptStartedAt = millis();
        staRetryAt = 0;
        staConnectedLast = false;
        networkError[0] = '\0';

        // Keep the setup AP online throughout the router connection attempt.
        if (!apEnabled)
            startAccessPoint(false);
        WiFi.mode(WIFI_AP_STA);
        WiFi.disconnect(false, false);
        WiFi.begin(staSsid, staPassword);

        JsonDocument response;
        response["ok"] = true;
        response["state"] = "connecting";
        response["apEnabled"] = apEnabled;
        sendJsonDocument(202, response);
        Serial.printf("[WiFi] Connecting to router SSID: %s\n", staSsid);
    }

    void saveApConfig()
    {
        JsonDocument doc;
        if (!requestJson(doc))
            return;

        if (!doc["ssid"].is<const char *>())
        {
            error(422, "AP SSID is required");
            return;
        }

        const char *requestedSsid = doc["ssid"].as<const char *>();
        const char *requestedPassword = doc["password"] | "";
        if (strlen(requestedSsid) < 1 || strlen(requestedSsid) > 32)
        {
            error(422, "AP SSID must contain 1-32 characters");
            return;
        }
        if (strlen(requestedPassword) > 0 && (strlen(requestedPassword) < 8 || strlen(requestedPassword) > 63))
        {
            error(422, "AP password must contain 8-63 characters, or be blank to keep the current password");
            return;
        }

        copyText(apSsid, sizeof(apSsid), requestedSsid);
        if (strlen(requestedPassword))
            copyText(apPassword, sizeof(apPassword), requestedPassword);
        saveSettings();

        JsonDocument response;
        response["ok"] = true;
        response["state"] = "restarting_ap";
        response["ssid"] = apSsid;
        sendJsonDocument(200, response);

        pendingApRestart = true;
        pendingNetworkActionAt = millis() + 350;
    }

    void disableApRequest()
    {
        if (!apEnabled)
        {
            reply("ap_already_disabled");
            return;
        }
        if (WiFi.status() != WL_CONNECTED)
        {
            error(409, "Connect to the router successfully before disabling the setup AP");
            return;
        }

        JsonDocument response;
        response["ok"] = true;
        response["state"] = "disabling_ap";
        response["routerIp"] = WiFi.localIP().toString();
        sendJsonDocument(200, response);

        pendingDisableAp = true;
        pendingNetworkActionAt = millis() + 350;
    }

    void apOnlyRequest()
    {
        JsonDocument response;
        response["ok"] = true;
        response["state"] = "switching_to_ap";
        sendJsonDocument(200, response);

        pendingApOnly = true;
        pendingNetworkActionAt = millis() + 350;
    }

    void networkStatus()
    {
        const bool connected = WiFi.status() == WL_CONNECTED;
        JsonDocument doc;
        doc["apEnabled"] = apEnabled;
        doc["apSsid"] = apSsid;
        doc["apIp"] = apEnabled ? WiFi.softAPIP().toString() : "";
        doc["staConnected"] = connected;
        doc["staConnecting"] = staConnecting;
        doc["staSsid"] = staSsid;
        doc["staIp"] = connected ? WiFi.localIP().toString() : "";
        doc["error"] = networkError;
        doc["mode"] = apEnabled && (staRequested || connected) ? "ap+sta"
                      : apEnabled                              ? "ap"
                      : connected                              ? "sta"
                                                               : "offline";
        sendJsonDocument(200, doc);
    }

    // ------------------------------------------------------------
    // LittleFS static files and not-found handling
    // ------------------------------------------------------------
    void sendFile(const char *path, const char *contentType)
    {
        File file = LittleFS.open(path, "r");
        if (!file || file.isDirectory())
        {
            if (file)
                file.close();
            server.send(404, "text/plain; charset=utf-8", "File not found");
            return;
        }

        server.sendHeader("Cache-Control", "no-cache");
        server.streamFile(file, contentType);
        file.close();
    }

    void notFound()
    {
        if (server.uri().startsWith("/api/"))
            error(404, "Unknown API endpoint");
        else
        {
            server.sendHeader("Location", "/", true);
            server.send(302, "text/plain", "Redirecting to setup page");
        }
    }

    void registerRoutes()
    {
        server.on("/", HTTP_GET, []()
                  { sendFile("/index.html", "text/html; charset=utf-8"); });
        server.on("/style.css", HTTP_GET, []()
                  { sendFile("/style.css", "text/css; charset=utf-8"); });
        server.on("/script.js", HTTP_GET, []()
                  { sendFile("/script.js", "application/javascript; charset=utf-8"); });
        server.on("/config.js", HTTP_GET, []()
                  { sendFile("/config.js", "application/javascript; charset=utf-8"); });

        server.on("/api/config", HTTP_GET, getDeviceConfig);
        server.on("/api/config", HTTP_POST, setDeviceConfig);
        server.on("/api/sequence", HTTP_POST, uploadProgram);
        server.on("/api/pause", HTTP_POST, pauseProgram);
        server.on("/api/resume", HTTP_POST, resumeProgram);
        server.on("/api/stop", HTTP_POST, stopProgram);
        server.on("/api/status", HTTP_GET, status);

        server.on("/api/network", HTTP_GET, networkStatus);
        server.on("/api/network/ap-config", HTTP_POST, saveApConfig);
        server.on("/api/network/connect", HTTP_POST, connectToRouter);
        server.on("/api/network/disable-ap", HTTP_POST, disableApRequest);
        server.on("/api/network/ap-mode", HTTP_POST, apOnlyRequest);
        server.onNotFound(notFound);
    }
} // namespace

uint16_t webLoadSettings(bool filesystemIsReady)
{
    filesystemReady = filesystemIsReady;
    uint16_t configuredLedCount = RGB_DEFAULT_LED_COUNT;
    if (!filesystemReady)
        return configuredLedCount;

    File file = LittleFS.open("/settings.json", "r");
    if (!file)
        return configuredLedCount;

    JsonDocument doc;
    const DeserializationError parseError = deserializeJson(doc, file);
    file.close();
    if (parseError)
    {
        Serial.println("[FS] settings.json is invalid; using defaults");
        return configuredLedCount;
    }

    const int storedCount = doc["ledCount"] | int(RGB_DEFAULT_LED_COUNT);
    if (storedCount >= 1 && storedCount <= MAX_LEDS)
        configuredLedCount = uint16_t(storedCount);

    const char *savedApSsid = doc["apSsid"] | DEFAULT_AP_SSID;
    const char *savedApPassword = doc["apPassword"] | DEFAULT_AP_PASSWORD;
    const char *savedStaSsid = doc["staSsid"] | "";
    const char *savedStaPassword = doc["staPassword"] | "";

    if (strlen(savedApSsid) >= 1 && strlen(savedApSsid) <= 32)
        copyText(apSsid, sizeof(apSsid), savedApSsid);
    if (strlen(savedApPassword) >= 8 && strlen(savedApPassword) <= 63)
        copyText(apPassword, sizeof(apPassword), savedApPassword);
    if (strlen(savedStaSsid) <= 32)
        copyText(staSsid, sizeof(staSsid), savedStaSsid);
    if (strlen(savedStaPassword) <= 63)
        copyText(staPassword, sizeof(staPassword), savedStaPassword);

    return configuredLedCount;
}

void webBegin()
{
    // AP is always the startup mode, even when router credentials were saved.
    WiFi.mode(WIFI_AP);
    startAccessPoint(false);

    registerRoutes();
    server.begin();

    Serial.println("[HTTP] Server started on port 80");
    Serial.println("[SYSTEM] Connect to the setup AP and open http://setup.io or http://192.168.4.1");
}

void webUpdate()
{
    if (apEnabled)
        dnsServer.processNextRequest();
    server.handleClient();

    const uint32_t now = millis();
    if ((pendingApRestart || pendingDisableAp || pendingApOnly) && now >= pendingNetworkActionAt)
    {
        if (pendingApOnly)
            switchToApOnly();
        else if (pendingDisableAp)
            disableSetupAp();
        else if (pendingApRestart)
            restartSetupAp();
    }

    updateNetworkState();
}
