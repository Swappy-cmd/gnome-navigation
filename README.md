# Navigation toggles for GNOME Quick Settings

A personal GNOME Shell extension that groups useful laptop controls in Quick Settings and a few compact top-bar indicators. The metadata declares GNOME Shell 50 and 51.

## Tiles and panels

- **ComputeMint** starts or stops the local service and refreshes its state.
- **Caffeine** prevents idle screen blanking and suspend, with timed options.
- **Pomodoro** starts a study/break timer; the remaining time appears by the clock.
- **GPU** changes among configured power modes through the local privileged helper.
- **VPN** toggles Cloudflare WARP.
- **Radio mic** controls the radio microphone state.
- **App audio mixer** shows and controls application audio.
- **Study layout** switches the configured study layout.
- The top bar can show **SSD temperature**, **Pomodoro countdown**, and the **currently playing track** when available.

Some controls call local commands or services and need those configured separately. The extension reports missing helpers in its menu or notifications.

## Install

1. Copy this directory to `~/.local/share/gnome-shell/extensions/navigation@cafinatedowl/`.
2. Enable it with `gnome-extensions enable navigation@cafinatedowl` (or use GNOME Extensions).
3. On Wayland, log out and back in if GNOME does not load the new extension. On X11, `Alt+F2`, then `r` can reload the shell.

The extension uses ES modules and GNOME Shell APIs. The included metadata lists GNOME 50 and 51; use the matching GNOME Shell version and check the journal if a future release changes those APIs.
