#pragma once

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cwchar>

namespace livemap {

struct ResolvedPtrs {
    uintptr_t* gSaveDataManager;
    uintptr_t* gPlayerManager;
    uintptr_t* gFieldSystem;
    uintptr_t* gObjObjects;
    int32_t* gNumElements;
};

inline bool EndsWithCaseInsensitiveW(const wchar_t* str, const wchar_t* suffix) {
    size_t n = std::wcslen(str), m = std::wcslen(suffix);
    return n >= m && _wcsicmp(str + (n - m), suffix) == 0;
}

inline void LogLine(HANDLE hLog, const char* msg) {
    if (hLog == INVALID_HANDLE_VALUE) return;
    DWORD written = 0;
    WriteFile(hLog, msg, static_cast<DWORD>(std::strlen(msg)), &written, nullptr);
    WriteFile(hLog, "\r\n", 2, &written, nullptr);
}

inline bool FindTextSection(uint8_t* base, uint8_t** outStart, size_t* outSize) {
    auto* dos = reinterpret_cast<IMAGE_DOS_HEADER*>(base);
    if (!base || dos->e_magic != IMAGE_DOS_SIGNATURE) return false;
    auto* nt = reinterpret_cast<IMAGE_NT_HEADERS64*>(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE) return false;
    IMAGE_SECTION_HEADER* sec = IMAGE_FIRST_SECTION(nt);
    for (WORD i = 0; i < nt->FileHeader.NumberOfSections; ++i) {
        if (std::strncmp(reinterpret_cast<const char*>(sec[i].Name), ".text", 8) == 0) {
            *outStart = base + sec[i].VirtualAddress;
            *outSize = sec[i].Misc.VirtualSize;
            return true;
        }
    }
    return false;
}

inline uint8_t* FindUniqueMask(uint8_t* start, size_t size, const uint8_t* pat, const char* mask, size_t len) {
    if (!start || size < len) return nullptr;
    uint8_t* hit = nullptr;
    size_t count = 0;
    const size_t limit = size - len;
    for (size_t i = 0; i <= limit; ++i) {
        bool ok = true;
        for (size_t j = 0; j < len; ++j) {
            if (mask[j] == 'x' && start[i + j] != pat[j]) { ok = false; break; }
        }
        if (ok) {
            hit = start + i;
            if (++count > 1) return nullptr;
        }
    }
    return (count == 1) ? hit : nullptr;
}

inline uintptr_t ResolveRip32(uint8_t* instr, size_t dispOff, size_t instrLen) {
    int32_t disp = 0;
    std::memcpy(&disp, instr + dispOff, sizeof(disp));
    return reinterpret_cast<uintptr_t>(instr + instrLen) + static_cast<intptr_t>(disp);
}

inline void ResolvePointers(uint8_t* base, uint8_t* text, size_t textSize, HANDLE hLog, ResolvedPtrs* out) {
    static const uint8_t patSave[] = {
        0x48,0x8B,0x0D,0,0,0,0, 0x48,0x85,0xC9, 0x75,0x41, 0x48,0x8B,0x0D,0,0,0,0, 0x48,0x85,0xC9, 0x75,0x0C,
        0xE8,0,0,0,0, 0x48,0x8B,0x0D,0,0,0,0, 0x48,0x8B,0x01, 0x45,0x33,0xC0, 0xBA,0xF0,0x6D,0x0B,0x00,
        0xFF,0x50,0x10, 0x48,0x85,0xC0, 0x74,0x0D, 0x48,0x8B,0xC8, 0xE8,0,0,0,0, 0x48,0x8B,0xC8, 0xEB,0x02,
        0x33,0xC9, 0x48,0x89,0x0D,0,0,0,0, 0x0F,0xB6,0x91,0xA0,0x69,0x0B,0x00
    };
    static const char mskSave[] = "xxx????xxxxx????xxxxx????x????xxx????xxxxxxxxxxxxxxxxxxx????xxxxxxx????xxxxxxx";

    static const uint8_t patPlayer[] = {
        0x48,0x8B,0x05,0,0,0,0, 0x48,0x85,0xC0, 0x0F,0x85,0,0,0,0, 0x48,0x8B,0x0D,0,0,0,0, 0x48,0x89,0x5C,0x24,0x38
    };
    static const char mskPlayer[] = "xxx????xxxxx????xxx????xxxxx";

    static const uint8_t patField[] = {
        0x48,0x8B,0x05,0,0,0,0, 0x48,0x8B,0xB8,0xD0,0x03,0x00,0x00, 0x48,0x85,0xFF, 0x74,0x0C, 0x48,0x8B,0xCF,
        0xE8,0,0,0,0, 0x84,0xC0, 0x75,0x03, 0x48,0x8B,0xFE, 0x48,0x63,0xAF,0x50,0x04,0x00,0x00
    };
    static const char mskField[] = "xxx????xxxxxxxxxxxxxxxx????xxxxxxxxxxxxxx";

    static const uint8_t patObjs[] = {
        0x44,0x8B,0x15,0,0,0,0, 0x4C,0x8B,0x1D,0,0,0,0, 0x40,0x84,0xED
    };
    static const char mskObjs[] = "xxx????xxx????xxx";

    uint8_t* hSave = FindUniqueMask(text, textSize, patSave, mskSave, sizeof(patSave));
    uint8_t* hPlayer = FindUniqueMask(text, textSize, patPlayer, mskPlayer, sizeof(patPlayer));
    uint8_t* hField = FindUniqueMask(text, textSize, patField, mskField, sizeof(patField));
    uint8_t* hObjs = FindUniqueMask(text, textSize, patObjs, mskObjs, sizeof(patObjs));

    uintptr_t b = reinterpret_cast<uintptr_t>(base);
    out->gSaveDataManager = reinterpret_cast<uintptr_t*>(hSave ? ResolveRip32(hSave, 3, 7) : (b + 0x057E9768));
    out->gPlayerManager   = reinterpret_cast<uintptr_t*>(hPlayer ? ResolveRip32(hPlayer, 3, 7) : (b + 0x057E9A88));
    out->gFieldSystem     = reinterpret_cast<uintptr_t*>(hField ? ResolveRip32(hField, 3, 7) : (b + 0x057E9AB0));
    out->gNumElements     = reinterpret_cast<int32_t*>(hObjs ? ResolveRip32(hObjs, 3, 7) : (b + 0x053BD48C));
    out->gObjObjects      = reinterpret_cast<uintptr_t*>(hObjs ? ResolveRip32(hObjs + 7, 3, 7) : (b + 0x053BD480));

    char buf[256];
    std::snprintf(buf, sizeof(buf), "Resolved via %s/%s/%s/%s: Save=0x%llX Player=0x%llX Field=0x%llX Objs=0x%llX",
        hSave ? "AOB" : "RVA", hPlayer ? "AOB" : "RVA", hField ? "AOB" : "RVA", hObjs ? "AOB" : "RVA",
        static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(out->gSaveDataManager) - b),
        static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(out->gPlayerManager) - b),
        static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(out->gFieldSystem) - b),
        static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(out->gObjObjects) - b));
    LogLine(hLog, buf);
}

} // namespace livemap
