#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include "memory_scanner.h"
#include "cloud_ws_client.h"
#include "menu_overlay.h"

#pragma comment(lib, "ws2_32.lib")

namespace {

constexpr uint16_t kUdpPort = 7778;
constexpr DWORD kPosIntervalMs = 50;
constexpr DWORD kFlagsHeartbeatMs = 2000;

struct LiveSample {
    bool hasPos;
    bool hasFlags;
    uint8_t playableChar;
    uint8_t chapter;
    uint8_t isHard;
    float x;
    float y;
    float z;
    float yaw;
    char area[64];
    uint8_t treasureBits[32];
    int openedUidCount;
    uint32_t openedUids[256];
    uint8_t resFlags[2048];
    uint8_t locFlags[1024];
};

uintptr_t ResolveWeakActor(uintptr_t playerMgr, int slot, uintptr_t objArr, int32_t numElems) {
    for (int sub = 0; sub < 2; ++sub) {
        size_t off = static_cast<size_t>(slot) * 0x40 + (sub == 0 ? 0x30 : 0x60);
        int32_t idx = *reinterpret_cast<const int32_t*>(playerMgr + off);
        int32_t serial = *reinterpret_cast<const int32_t*>(playerMgr + off + 4);
        if (serial == 0 || idx < 0 || idx >= numElems) continue;
        uintptr_t item = objArr + static_cast<uintptr_t>(idx) * 24;
        if (*reinterpret_cast<const int32_t*>(item + 0x10) != serial) continue;
        if ((*reinterpret_cast<const uint32_t*>(item + 0x08) & 0x30000000u) != 0) continue;
        uintptr_t actor = *reinterpret_cast<const uintptr_t*>(item);
        if (actor) return actor;
    }
    return 0;
}

void ReadSaveState(uintptr_t saveMgr, LiveSample* out) {
    if (!saveMgr || std::memcmp(reinterpret_cast<const void*>(saveMgr + 0x880), "RESDRESD", 8) != 0) return;

    out->playableChar = *reinterpret_cast<const uint8_t*>(saveMgr + 0x437F4);
    out->chapter = *reinterpret_cast<const uint8_t*>(saveMgr + 0x437F5);
    out->isHard = *reinterpret_cast<const uint8_t*>(saveMgr + 0x437F9);
    std::memcpy(out->resFlags, reinterpret_cast<const void*>(saveMgr + 0x42FF0), sizeof(out->resFlags));

    if (std::memcmp(reinterpret_cast<const void*>(saveMgr + 0x50880), "LOSDLOSD", 8) != 0) return;

    uint32_t treasureUids[256];
    std::memcpy(out->treasureBits, reinterpret_cast<const void*>(saveMgr + 0x50970), sizeof(out->treasureBits));
    std::memcpy(treasureUids, reinterpret_cast<const void*>(saveMgr + 0x55A70), sizeof(treasureUids));
    std::memcpy(out->locFlags, reinterpret_cast<const void*>(saveMgr + 0x56110), sizeof(out->locFlags));

    int count = 0;
    for (int i = 0; i < 256; ++i) {
        if (((out->treasureBits[i >> 3] >> (i & 7)) & 1) && treasureUids[i] != 0) {
            out->openedUids[count++] = treasureUids[i];
        }
    }
    out->openedUidCount = count;
    out->hasFlags = true;
}

void ReadAreaName(uintptr_t fieldSys, LiveSample* out) {
    if (!fieldSys) return;
    uintptr_t locObj = *reinterpret_cast<const uintptr_t*>(fieldSys + 0x3D0);
    if (!locObj) return;
    const wchar_t* wstr = *reinterpret_cast<const wchar_t* const*>(locObj + 0x448);
    int32_t len = *reinterpret_cast<const int32_t*>(locObj + 0x450);
    if (wstr && len > 1 && len < 63) {
        int n = WideCharToMultiByte(CP_UTF8, 0, wstr, len - 1, out->area, sizeof(out->area) - 1, nullptr, nullptr);
        if (n > 0) out->area[n] = '\0';
    }
}

void ReadPlayerPose(const livemap::ResolvedPtrs* ptrs, LiveSample* out) {
    uintptr_t playerMgr = *ptrs->gPlayerManager;
    uintptr_t objArr = *ptrs->gObjObjects;
    int32_t numElems = *ptrs->gNumElements;
    if (!playerMgr || !objArr || numElems <= 0) return;

    int primary = (out->playableChar < 8) ? static_cast<int>(out->playableChar) : 0;
    uintptr_t actor = ResolveWeakActor(playerMgr, primary, objArr, numElems);
    for (int s = 0; !actor && s < 7; ++s) {
        if (s != primary) actor = ResolveWeakActor(playerMgr, s, objArr, numElems);
    }
    if (!actor) return;

    uintptr_t root = *reinterpret_cast<const uintptr_t*>(actor + 0x160);
    if (!root) return;

    float q[4], p[3];
    std::memcpy(q, reinterpret_cast<const void*>(root + 0x1A0), sizeof(q));
    std::memcpy(p, reinterpret_cast<const void*>(root + 0x1B0), sizeof(p));
    if (std::isfinite(p[0]) && std::isfinite(p[1]) && std::isfinite(p[2]) &&
        std::fabs(p[0]) < 1e7f && std::fabs(p[1]) < 1e7f) {
        out->x = p[0];
        out->y = p[1];
        out->z = p[2];
        float siny = 2.0f * (q[3] * q[2] + q[0] * q[1]);
        float cosy = 1.0f - 2.0f * (q[1] * q[1] + q[2] * q[2]);
        out->yaw = std::atan2f(siny, cosy) * 57.2957795f;
        out->hasPos = true;
    }
}

bool SampleGameState(const livemap::ResolvedPtrs* ptrs, LiveSample* out) {
    std::memset(out, 0, sizeof(*out));
    __try {
        ReadSaveState(*ptrs->gSaveDataManager, out);
        ReadAreaName(*ptrs->gFieldSystem, out);
        ReadPlayerPose(ptrs, out);
        return true;
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        return false;
    }
}

void AppendHex(char* dst, size_t dstCap, size_t* pos, const uint8_t* src, size_t len) {
    static const char kHex[] = "0123456789abcdef";
    for (size_t i = 0; i < len && (*pos + 2) < dstCap; ++i) {
        dst[(*pos)++] = kHex[(src[i] >> 4) & 0xF];
        dst[(*pos)++] = kHex[src[i] & 0xF];
    }
}

size_t FormatFlagsPacket(const LiveSample& s, char* buf, size_t cap) {
    size_t p = static_cast<size_t>(std::snprintf(buf, cap, "{\"type\":\"flags\",\"area\":\"%s\",\"openedUids\":[", s.area));
    for (int i = 0; i < s.openedUidCount && (p + 16) < cap; ++i) {
        p += static_cast<size_t>(std::snprintf(buf + p, cap - p, "%s%u", i ? "," : "", s.openedUids[i]));
    }
    p += static_cast<size_t>(std::snprintf(buf + p, cap - p, "],\"rsf\":\""));
    AppendHex(buf, cap, &p, s.resFlags, sizeof(s.resFlags));
    p += static_cast<size_t>(std::snprintf(buf + p, cap - p, "\",\"lsf\":\""));
    AppendHex(buf, cap, &p, s.locFlags, sizeof(s.locFlags));
    p += static_cast<size_t>(std::snprintf(buf + p, cap - p, "\"}"));
    return p;
}

DWORD WINAPI WorkerThread(LPVOID lpParam) {
    HMODULE hModule = static_cast<HMODULE>(lpParam);
    wchar_t exePath[MAX_PATH] = {};
    if (!GetModuleFileNameW(nullptr, exePath, MAX_PATH)) return 0;
    if (!livemap::EndsWithCaseInsensitiveW(exePath, L"\\ff7remake_.exe") && _wcsicmp(exePath, L"ff7remake_.exe") != 0) return 0;

    wchar_t logPath[MAX_PATH] = {};
    DWORD modLen = GetModuleFileNameW(hModule, logPath, MAX_PATH);
    if (modLen > 0 && modLen < MAX_PATH - 4) {
        wchar_t* dot = std::wcsrchr(logPath, L'.');
        if (dot) wcscpy_s(dot, MAX_PATH - static_cast<size_t>(dot - logPath), L".log");
        else wcscat_s(logPath, MAX_PATH, L".log");
    }
    HANDLE hLog = CreateFileW(logPath, GENERIC_WRITE, FILE_SHARE_READ, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    livemap::LogLine(hLog, "LiveMapRelay started in ff7remake_.exe");

    uint8_t* base = reinterpret_cast<uint8_t*>(GetModuleHandleW(nullptr));
    uint8_t* textStart = nullptr;
    size_t textSize = 0;
    livemap::ResolvedPtrs ptrs{};
    if (!livemap::FindTextSection(base, &textStart, &textSize)) {
        livemap::LogLine(hLog, "ERROR: .text section not found");
        if (hLog != INVALID_HANDLE_VALUE) CloseHandle(hLog);
        return 0;
    }
    livemap::ResolvePointers(base, textStart, textSize, hLog, &ptrs);
    if (hLog != INVALID_HANDLE_VALUE) CloseHandle(hLog);

    livemap::RelayConfig cfg{};
    livemap::LoadRelayConfig(hModule, &cfg);
    livemap::CloudWsClient cloudClient;
    cloudClient.Start(cfg);
    livemap::MenuOverlay menuOverlay;
    menuOverlay.Start(&cloudClient);

    WSADATA wsa{};
    SOCKET sock = INVALID_SOCKET;
    sockaddr_in addr{};
    if (WSAStartup(MAKEWORD(2, 2), &wsa) == 0) {
        sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
        if (sock != INVALID_SOCKET) {
            u_long nonBlocking = 1;
            ioctlsocket(sock, FIONBIO, &nonBlocking);
            addr.sin_family = AF_INET;
            addr.sin_port = htons(kUdpPort);
            inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
        }
    }

    LiveSample sample{}, prevFlags{};
    bool sentFlagsOnce = false;
    ULONGLONG lastFlagsTick = 0;
    ULONGLONG lastCloudPosTick = 0;
    static char posBuf[512];
    static char flagsBuf[12288];

    for (;;) {
        if (SampleGameState(&ptrs, &sample)) {
            bool inMenu = (sample.area[0] == '\0') || (_stricmp(sample.area, "005-TITLB") == 0) || !sample.hasPos;
            menuOverlay.SetInMainMenu(inMenu);

            int n = std::snprintf(posBuf, sizeof(posBuf),
                "{\"type\":\"pos\",\"ok\":%s,\"area\":\"%s\",\"chapter\":%u,\"char\":%u,\"hard\":%u,\"x\":%.2f,\"y\":%.2f,\"z\":%.2f,\"yaw\":%.2f}",
                sample.hasPos ? "true" : "false", sample.area,
                sample.chapter, sample.playableChar, sample.isHard,
                sample.x, sample.y, sample.z, sample.yaw);
            if (n > 0) {
                if (sock != INVALID_SOCKET) {
                    sendto(sock, posBuf, n, 0, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr));
                }
                ULONGLONG now = GetTickCount64();
                if (now - lastCloudPosTick >= 100) {
                    cloudClient.EnqueuePos(posBuf, static_cast<size_t>(n));
                    lastCloudPosTick = now;
                }
            }

            ULONGLONG now = GetTickCount64();
            bool changed = !sentFlagsOnce ||
                std::strcmp(sample.area, prevFlags.area) != 0 ||
                sample.openedUidCount != prevFlags.openedUidCount ||
                std::memcmp(sample.openedUids, prevFlags.openedUids, static_cast<size_t>(sample.openedUidCount) * sizeof(uint32_t)) != 0 ||
                std::memcmp(sample.resFlags, prevFlags.resFlags, sizeof(sample.resFlags)) != 0 ||
                std::memcmp(sample.locFlags, prevFlags.locFlags, sizeof(sample.locFlags)) != 0;

            if (sample.hasFlags && (changed || (now - lastFlagsTick) >= kFlagsHeartbeatMs)) {
                size_t fl = FormatFlagsPacket(sample, flagsBuf, sizeof(flagsBuf));
                if (sock != INVALID_SOCKET) {
                    sendto(sock, flagsBuf, static_cast<int>(fl), 0, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr));
                }
                cloudClient.EnqueueFlags(flagsBuf, fl);
                std::memcpy(&prevFlags, &sample, sizeof(prevFlags));
                sentFlagsOnce = true;
                lastFlagsTick = now;
            }
        }
        Sleep(kPosIntervalMs);
    }
}

} // namespace

BOOL APIENTRY DllMain(HMODULE hModule, DWORD ul_reason_for_call, LPVOID /*lpReserved*/) {
    if (ul_reason_for_call == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(hModule);
        HANDLE hThread = CreateThread(nullptr, 0, WorkerThread, hModule, 0, nullptr);
        if (hThread) CloseHandle(hThread);
    }
    return TRUE;
}
