#pragma once

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdio>
#include <cstring>
#include "cloud_ws_client.h"

#pragma comment(lib, "user32.lib")
#pragma comment(lib, "gdi32.lib")

namespace livemap {

class MenuOverlay {
public:
    void Start(CloudWsClient* cloudClient) {
        cloud_ = cloudClient;
        running_ = true;
        thread_ = CreateThread(nullptr, 0, &MenuOverlay::ThreadProc, this, 0, nullptr);
    }

    void Stop() {
        running_ = false;
        if (thread_) {
            WaitForSingleObject(thread_, 1500);
            CloseHandle(thread_);
            thread_ = nullptr;
        }
    }

    void SetInMainMenu(bool inMenu) {
        InterlockedExchange(&inMainMenu_, inMenu ? 1L : 0L);
    }

private:
    struct FindCtx {
        DWORD pid;
        HWND found;
    };

    static BOOL CALLBACK EnumGameWinProc(HWND hwnd, LPARAM lp) {
        auto* ctx = reinterpret_cast<FindCtx*>(lp);
        DWORD pid = 0;
        GetWindowThreadProcessId(hwnd, &pid);
        if (pid != ctx->pid) return TRUE;
        if (!IsWindowVisible(hwnd) || GetWindow(hwnd, GW_OWNER) != nullptr) return TRUE;
        RECT rc{};
        if (GetWindowRect(hwnd, &rc) && (rc.right - rc.left) > 300 && (rc.bottom - rc.top) > 200) {
            ctx->found = hwnd;
            return FALSE;
        }
        return TRUE;
    }

    static HWND FindGameWindow() {
        FindCtx ctx{ GetCurrentProcessId(), nullptr };
        EnumWindows(&MenuOverlay::EnumGameWinProc, reinterpret_cast<LPARAM>(&ctx));
        return ctx.found;
    }

    static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
        if (msg == WM_ERASEBKGND) return 1;
        if (msg == WM_PAINT) {
            auto* self = reinterpret_cast<MenuOverlay*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
            PAINTSTRUCT ps{};
            HDC hdc = BeginPaint(hwnd, &ps);
            if (self) self->PaintBadge(hdc, ps.rcPaint);
            EndPaint(hwnd, &ps);
            return 0;
        }
        return DefWindowProcW(hwnd, msg, wp, lp);
    }

    void PaintBadge(HDC hdc, const RECT& rc) {
        HDC memDc = CreateCompatibleDC(hdc);
        HBITMAP bmp = CreateCompatibleBitmap(hdc, rc.right - rc.left, rc.bottom - rc.top);
        HGDIOBJ oldBmp = SelectObject(memDc, bmp);

        RECT box{ 0, 0, rc.right - rc.left, rc.bottom - rc.top };
        HBRUSH bgBrush = CreateSolidBrush(RGB(10, 15, 26));
        FillRect(memDc, &box, bgBrush);
        DeleteObject(bgBrush);

        HPEN borderPen = CreatePen(PS_SOLID, 1, connected_ ? RGB(34, 211, 238) : RGB(63, 63, 70));
        HGDIOBJ oldPen = SelectObject(memDc, borderPen);
        HGDIOBJ oldBr = SelectObject(memDc, GetStockObject(NULL_BRUSH));
        RoundRect(memDc, 0, 0, box.right, box.bottom, 10, 10);
        SelectObject(memDc, oldBr);
        SelectObject(memDc, oldPen);
        DeleteObject(borderPen);

        COLORREF dotColor = connected_ ? RGB(52, 211, 153) : RGB(251, 191, 36);
        HBRUSH dotBrush = CreateSolidBrush(dotColor);
        HPEN dotPen = CreatePen(PS_SOLID, 1, dotColor);
        oldPen = SelectObject(memDc, dotPen);
        oldBr = SelectObject(memDc, dotBrush);
        Ellipse(memDc, 14, 14, 23, 23);
        SelectObject(memDc, oldBr);
        SelectObject(memDc, oldPen);
        DeleteObject(dotBrush);
        DeleteObject(dotPen);

        SetBkMode(memDc, TRANSPARENT);
        HFONT fBold = CreateFontW(-15, 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");
        HFONT fSub = CreateFontW(-12, 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, 0, 0, CLEARTYPE_QUALITY, 0, L"Segoe UI");

        wchar_t line1[96] = {};
        wchar_t roomW[32] = {};
        MultiByteToWideChar(CP_UTF8, 0, room_, -1, roomW, 32);
        _snwprintf_s(line1, _TRUNCATE, L"FF7 LiveMap  |  Room: %ls", roomW);

        wchar_t line2[128] = {};
        wchar_t stW[48] = {};
        MultiByteToWideChar(CP_UTF8, 0, status_, -1, stW, 48);
        _snwprintf_s(line2, _TRUNCATE, L"ff7-notes.dunhas.com  ·  %ls  ·  [F9] Hide", stW);

        HGDIOBJ oldFont = SelectObject(memDc, fBold);
        SetTextColor(memDc, RGB(244, 244, 245));
        RECT r1{ 30, 9, box.right - 12, 29 };
        DrawTextW(memDc, line1, -1, &r1, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);

        SelectObject(memDc, fSub);
        SetTextColor(memDc, RGB(148, 163, 184));
        RECT r2{ 30, 30, box.right - 12, 48 };
        DrawTextW(memDc, line2, -1, &r2, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);

        SelectObject(memDc, oldFont);
        DeleteObject(fBold);
        DeleteObject(fSub);

        BitBlt(hdc, rc.left, rc.top, box.right, box.bottom, memDc, 0, 0, SRCCOPY);
        SelectObject(memDc, oldBmp);
        DeleteObject(bmp);
        DeleteDC(memDc);
    }

    static DWORD WINAPI ThreadProc(LPVOID param) {
        static_cast<MenuOverlay*>(param)->RunLoop();
        return 0;
    }

    void RunLoop() {
        const wchar_t* clsName = L"FF7RLiveMapMenuBadge";
        WNDCLASSEXW wc{ sizeof(WNDCLASSEXW) };
        wc.lpfnWndProc = &MenuOverlay::WndProc;
        wc.hInstance = GetModuleHandleW(nullptr);
        wc.lpszClassName = clsName;
        RegisterClassExW(&wc);

        constexpr int kW = 330, kH = 56;
        HWND badge = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            clsName, L"", WS_POPUP,
            24, 24, kW, kH, nullptr, nullptr, wc.hInstance, nullptr);
        if (!badge) return;

        SetWindowLongPtrW(badge, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
        SetLayeredWindowAttributes(badge, 0, 232, LWA_ALPHA);

        bool userVisible = true;
        bool wasShown = false;
        bool prevF9Down = false;
        HWND gameHwnd = nullptr;
        char lastSig[96] = {};

        while (running_) {
            MSG msg;
            while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            if (!gameHwnd || !IsWindow(gameHwnd)) gameHwnd = FindGameWindow();
            bool inMenu = InterlockedCompareExchange(&inMainMenu_, 0, 0) != 0;
            bool isFg = gameHwnd && (GetForegroundWindow() == gameHwnd) && !IsIconic(gameHwnd);

            // Toggle visibility on F9 only while in main menu and game is focused
            if (inMenu && isFg) {
                bool f9Down = (GetAsyncKeyState(VK_F9) & 0x8000) != 0;
                if (f9Down && !prevF9Down) userVisible = !userVisible;
                prevF9Down = f9Down;
            } else {
                prevF9Down = false;
            }

            bool shouldShow = inMenu && isFg && userVisible;
            if (shouldShow) {
                if (cloud_) cloud_->GetSnapshot(room_, sizeof(room_), status_, sizeof(status_), &connected_);
                RECT rc{};
                if (GetWindowRect(gameHwnd, &rc)) {
                    int x = rc.right - kW - 24;
                    int y = rc.top + 24;
                    SetWindowPos(badge, HWND_TOPMOST, x, y, kW, kH, SWP_NOACTIVATE | (wasShown ? 0 : SWP_SHOWWINDOW));
                } else if (!wasShown) {
                    ShowWindow(badge, SW_SHOWNOACTIVATE);
                }
                wasShown = true;

                char sig[96];
                std::snprintf(sig, sizeof(sig), "%s|%s|%d", room_, status_, connected_ ? 1 : 0);
                if (std::strcmp(sig, lastSig) != 0) {
                    std::snprintf(lastSig, sizeof(lastSig), "%s", sig);
                    InvalidateRect(badge, nullptr, FALSE);
                }
            } else if (wasShown) {
                ShowWindow(badge, SW_HIDE);
                wasShown = false;
            }

            Sleep(40);
        }

        DestroyWindow(badge);
    }

    CloudWsClient* cloud_ = nullptr;
    HANDLE thread_ = nullptr;
    volatile bool running_ = false;
    volatile LONG inMainMenu_ = 1;
    bool connected_ = false;
    char room_[32]{ "MAIN" };
    char status_[48]{ "Connecting..." };
};

} // namespace livemap
