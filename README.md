# Wayfire IPC Client (GJS)

A high-performance synchronization client for the Wayfire compositor, built using GObject Introspection (GJS). This tool provides a low-level interface to manipulate compositor state, window management, and custom plugin signals through Unix Domain Sockets.

## Technical Highlights

* **Binary Protocol Handling**: Manually implements the Wayfire IPC binary framing, including 4-byte little-endian length headers for message delimitation.
* **Socket Discovery**: Automated lookup of active compositor sockets via `XDG_RUNTIME_DIR` and `/tmp` fallbacks.
* **GIO Integration**: Utilizes `Gio.DataInputStream` and `Gio.DataOutputStream` for buffered, non-blocking I/O operations.
* **Event Orchestration**: Features an internal event queue to handle asynchronous compositor signals (`pendingEvents`) without interrupting synchronous request-response cycles.

## Core Capabilities

* **Workspace Management**: Grid-based navigation and window set (wset) manipulation.
* **View Control**: Precise geometry configuration, focus steering, and tiling layout overrides.
* **Hardware Interop**: Real-time keyboard layout switching and input device configuration.
* **Interactive Diagnostics**: Built-in method discovery and toplevel view filtering.

## Topics
`gjs`, `wayland-ipc`, `unix-sockets`, `linux-desktop`, `automation`, `wayfire`
