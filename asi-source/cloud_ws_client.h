#pragma once

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winhttp.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cwchar>
#include "memory_scanner.h"

#pragma comment(lib, "winhttp.lib")

namespace livemap {

struct RelayConfig {
    wchar_t cloudHost[128];
    wchar_t cloudPath[128];
    wchar_t hostSecret[160];
    char initialRoom[32];
};

inline void LoadRelayConfig(HMODULE hMod, RelayConfig* out) {
    std::memset(out, 0, sizeof(*out));
    wcscpy_s(out->cloudHost, L"ff7-notes.dunhas.com");
    wcscpy_s(out->cloudPath, L"/ws?role=host");
    std::snprintf(out->initialRoom, sizeof(out->initialRoom), "MAIN");

    wchar_t iniPath[MAX_PATH] = {};
    DWORD n = GetModuleFileNameW(hMod, iniPath, MAX_PATH);
    if (n == 0 || n >= MAX_PATH) return;
    wchar_t* slash = std::wcsrchr(iniPath, L'\\');
    if (slash) *(slash + 1) = L'\0';
    wcscat_s(iniPath, L"LiveMapRelay.ini");

    GetPrivateProfileStringW(L"LiveMapRelay", L"CloudHost", L"ff7-notes.dunhas.com", out->cloudHost, 128, iniPath);
    GetPrivateProfileStringW(L"LiveMapRelay", L"CloudPath", L"/ws?role=host", out->cloudPath, 128, iniPath);
    GetPrivateProfileStringW(L"LiveMapRelay", L"HostSecret", L"", out->hostSecret, 160, iniPath);

    wchar_t roomW[32] = {};
    GetPrivateProfileStringW(L"LiveMapRelay", L"Room", L"MAIN", roomW, 32, iniPath);
    char roomA[32] = {};
    int conv = WideCharToMultiByte(CP_UTF8, 0, roomW, -1, roomA, sizeof(roomA), nullptr, nullptr);
    if (conv > 1) {
        size_t outLen = 0;
        for (size_t i = 0; roomA[i] && outLen < 24; ++i) {
            char ch = roomA[i];
            if (ch >= 'a' && ch <= 'z') ch = static_cast<char>(ch - 'a' + 'A');
            if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-') {
                out->initialRoom[outLen++] = ch;
            }
        }
        out->initialRoom[outLen] = '\0';
        if (outLen < 2) std::snprintf(out->initialRoom, sizeof(out->initialRoom), "MAIN");
    }
}

class CloudWsClient {
public:
    CloudWsClient() {
        InitializeCriticalSection(&cs_);
        std::snprintf(room_, sizeof(room_), "MAIN");
        std::snprintf(status_, sizeof(status_), "Offline");
        ULONGLONG seed = GetTickCount64() ^ (static_cast<ULONGLONG>(GetCurrentProcessId()) << 16);
        std::snprintf(hostId_, sizeof(hostId_), "%016llx", static_cast<unsigned long long>(seed));
    }

    ~CloudWsClient() {
        Stop();
        DeleteCriticalSection(&cs_);
    }

    void Start(const RelayConfig& cfg) {
        cfg_ = cfg;
        EnterCriticalSection(&cs_);
        std::snprintf(room_, sizeof(room_), "%s", cfg_.initialRoom[0] ? cfg_.initialRoom : "MAIN");
        if (cfg_.hostSecret[0] == L'\0') {
            std::snprintf(status_, sizeof(status_), "Local Only (No Secret)");
            LeaveCriticalSection(&cs_);
            return;
        }
        std::snprintf(status_, sizeof(status_), "Connecting...");
        LeaveCriticalSection(&cs_);

        running_ = true;
        thread_ = CreateThread(nullptr, 0, &CloudWsClient::ThreadProc, this, 0, nullptr);
    }

    void Stop() {
        running_ = false;
        if (thread_) {
            WaitForSingleObject(thread_, 2000);
            CloseHandle(thread_);
            thread_ = nullptr;
        }
    }

    void EnqueuePos(const char* json, size_t len) {
        if (!running_ || len == 0 || len >= sizeof(pendingPos_)) return;
        EnterCriticalSection(&cs_);
        std::memcpy(pendingPos_, json, len + 1);
        pendingPosLen_ = len;
        hasPendingPos_ = true;
        LeaveCriticalSection(&cs_);
    }

    void EnqueueFlags(const char* json, size_t len) {
        if (!running_ || len == 0 || len >= sizeof(pendingFlags_)) return;
        EnterCriticalSection(&cs_);
        std::memcpy(pendingFlags_, json, len + 1);
        pendingFlagsLen_ = len;
        hasPendingFlags_ = true;
        LeaveCriticalSection(&cs_);
    }

    void GetSnapshot(char* outRoom, size_t roomCap, char* outStatus, size_t statusCap, bool* outConnected) {
        EnterCriticalSection(&cs_);
        std::snprintf(outRoom, roomCap, "%s", room_);
        std::snprintf(outStatus, statusCap, "%s", status_);
        *outConnected = connected_;
        LeaveCriticalSection(&cs_);
    }

private:
    static DWORD WINAPI ThreadProc(LPVOID param) {
        static_cast<CloudWsClient*>(param)->RunLoop();
        return 0;
    }

    void SetStatus(const char* status, bool connected) {
        EnterCriticalSection(&cs_);
        std::snprintf(status_, sizeof(status_), "%s", status);
        connected_ = connected;
        LeaveCriticalSection(&cs_);
    }

    void GenerateFallbackRoom() {
        static const char kAlpha[] = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        ULONGLONG r = GetTickCount64() ^ (static_cast<ULONGLONG>(GetCurrentProcessId()) * 2654435761ULL);
        char nextRoom[8] = {};
        for (int i = 0; i < 4; ++i) {
            r = r * 6364136223846793005ULL + 1442695040888963407ULL;
            nextRoom[i] = kAlpha[(r >> 32) % (sizeof(kAlpha) - 1)];
        }
        EnterCriticalSection(&cs_);
        std::snprintf(room_, sizeof(room_), "%s", nextRoom);
        std::snprintf(status_, sizeof(status_), "Room Busy -> %s", nextRoom);
        connected_ = false;
        LeaveCriticalSection(&cs_);
    }

    bool SendUtf8(HINTERNET hWs, const char* data, size_t len) {
        DWORD err = WinHttpWebSocketSend(
            hWs,
            WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE,
            const_cast<char*>(data),
            static_cast<DWORD>(len));
        return err == ERROR_SUCCESS;
    }

    void RunLoop() {
        DWORD backoffMs = 2000;
        while (running_) {
            char curRoom[32] = {};
            EnterCriticalSection(&cs_);
            std::snprintf(curRoom, sizeof(curRoom), "%s", room_);
            LeaveCriticalSection(&cs_);

            wchar_t roomW[32] = {};
            MultiByteToWideChar(CP_UTF8, 0, curRoom, -1, roomW, 32);

            wchar_t fullPath[220] = {};
            const wchar_t* sep = std::wcschr(cfg_.cloudPath, L'?') ? L"&" : L"?";
            _snwprintf_s(fullPath, _TRUNCATE, L"%ls%lsroom=%ls", cfg_.cloudPath, sep, roomW);

            wchar_t headers[320] = {};
            wchar_t hostIdW[32] = {};
            MultiByteToWideChar(CP_UTF8, 0, hostId_, -1, hostIdW, 32);
            _snwprintf_s(headers, _TRUNCATE, L"Authorization: Bearer %ls\r\nX-Host-Id: %ls\r\n", cfg_.hostSecret, hostIdW);

            HINTERNET hSession = WinHttpOpen(L"FF7R-LiveMap/1.0", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, nullptr, nullptr, 0);
            HINTERNET hConn = hSession ? WinHttpConnect(hSession, cfg_.cloudHost, INTERNET_DEFAULT_HTTPS_PORT, 0) : nullptr;
            HINTERNET hReq = hConn ? WinHttpOpenRequest(hConn, L"GET", fullPath, nullptr, nullptr, nullptr, WINHTTP_FLAG_SECURE) : nullptr;

            bool retryNow = false;
            if (hReq && WinHttpSetOption(hReq, WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET, nullptr, 0)) {
                WinHttpAddRequestHeaders(hReq, headers, static_cast<DWORD>(-1), WINHTTP_ADDREQ_FLAG_ADD);
                if (WinHttpSendRequest(hReq, nullptr, 0, nullptr, 0, 0, 0) && WinHttpReceiveResponse(hReq, nullptr)) {
                    DWORD statusCode = 0, sz = sizeof(statusCode);
                    WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &statusCode, &sz, nullptr);

                    if (statusCode == 101) {
                        HINTERNET hWs = WinHttpWebSocketCompleteUpgrade(hReq, 0);
                        WinHttpCloseHandle(hReq);
                        hReq = nullptr;
                        if (hWs) {
                            SetStatus("Cloud Live", true);
                            backoffMs = 2000;
                            PumpWebSocket(hWs);
                            WinHttpWebSocketClose(hWs, WINHTTP_WEB_SOCKET_SUCCESS_CLOSE_STATUS, nullptr, 0);
                            WinHttpCloseHandle(hWs);
                            SetStatus("Reconnecting...", false);
                        }
                    } else if (statusCode == 409) {
                        GenerateFallbackRoom();
                        retryNow = true;
                    } else if (statusCode == 403) {
                        SetStatus("Auth Error (403)", false);
                        backoffMs = 15000;
                    } else {
                        char msg[40];
                        std::snprintf(msg, sizeof(msg), "HTTP %lu", static_cast<unsigned long>(statusCode));
                        SetStatus(msg, false);
                    }
                } else {
                    SetStatus("Offline / Retry", false);
                }
            }

            if (hReq) WinHttpCloseHandle(hReq);
            if (hConn) WinHttpCloseHandle(hConn);
            if (hSession) WinHttpCloseHandle(hSession);

            if (!retryNow && running_) {
                for (DWORD waited = 0; waited < backoffMs && running_; waited += 200) Sleep(200);
                backoffMs = (backoffMs < 10000) ? (backoffMs + 2000) : 10000;
            }
        }
    }

    void PumpWebSocket(HINTERNET hWs) {
        ULONGLONG lastPing = GetTickCount64();
        static char flagsCopy[12288];
        static char posCopy[512];

        while (running_) {
            size_t flLen = 0, posLen = 0;
            EnterCriticalSection(&cs_);
            if (hasPendingFlags_) {
                flLen = pendingFlagsLen_;
                std::memcpy(flagsCopy, pendingFlags_, flLen + 1);
                hasPendingFlags_ = false;
            }
            if (hasPendingPos_) {
                posLen = pendingPosLen_;
                std::memcpy(posCopy, pendingPos_, posLen + 1);
                hasPendingPos_ = false;
            }
            LeaveCriticalSection(&cs_);

            if (flLen > 0 && !SendUtf8(hWs, flagsCopy, flLen)) return;
            if (posLen > 0 && !SendUtf8(hWs, posCopy, posLen)) return;

            ULONGLONG now = GetTickCount64();
            if (now - lastPing >= 15000) {
                static const char kPing[] = "{\"type\":\"ping\"}";
                if (!SendUtf8(hWs, kPing, sizeof(kPing) - 1)) return;
                lastPing = now;
            }
            Sleep(40);
        }
    }

    RelayConfig cfg_{};
    CRITICAL_SECTION cs_{};
    HANDLE thread_ = nullptr;
    volatile bool running_ = false;
    bool connected_ = false;
    char room_[32]{};
    char status_[48]{};
    char hostId_[24]{};
    char pendingPos_[512]{};
    size_t pendingPosLen_ = 0;
    bool hasPendingPos_ = false;
    char pendingFlags_[12288]{};
    size_t pendingFlagsLen_ = 0;
    bool hasPendingFlags_ = false;
};

} // namespace livemap
