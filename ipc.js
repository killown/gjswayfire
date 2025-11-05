#!/usr/bin/gjs

const { Gio, GLib } = imports.gi;
const ByteArray = imports.byteArray;

function getMsgTemplate(method) {
  return { method: method, data: {} };
}

function geometryToJson(x, y, w, h) {
  return { x: x, y: y, w: w, h: h };
}

class WayfireSocketError extends Error {}

class WayfireSocket {
  constructor(options = {}) {
    let { socket_name = null, allow_manual_search = false } = options;

    if (socket_name === null) {
      const envSocket = GLib.getenv("WAYFIRE_SOCKET");
      socket_name = envSocket ? envSocket.trim() : null;
    }

    this.socketName = null;
    this.connection = null;
    this.input = null;
    this.output = null;
    this.timeout = 3;
    this.pendingEvents = [];

    if (socket_name !== null) {
      try {
        this.connectClient(socket_name);
        this.socketName = socket_name;
      } catch (e) {
        // Connection failed
      }
    }

    if (this.socketName === null && allow_manual_search) {
      const socketList = this._findCandidateSockets();
      for (const candidate of socketList) {
        try {
          this.connectClient(candidate);
          this.socketName = candidate;
          break;
        } catch (e) {
          // Try next candidate
        }
      }
    }

    if (this.socketName === null) {
      if (!allow_manual_search) {
        throw new WayfireSocketError(
          "Failed to find a suitable Wayfire socket! " +
            "Ensure 'ipc' and 'ipc-rules' are loaded and Wayfire is restarted, " +
            "or try setting allow_manual_search=True to look in standard locations.",
        );
      } else {
        throw new WayfireSocketError(
          "Failed to find a suitable Wayfire socket! " +
            "Manual search was performed, but no working socket was found. " +
            "Please ensure Wayfire's 'ipc' and 'ipc-rules' plugins are active.",
        );
      }
    }
  }

  _findCandidateSockets() {
    const socketList = [];
    const runtimeDir = GLib.getenv("XDG_RUNTIME_DIR");
    if (runtimeDir) {
      try {
        const dir = Gio.File.new_for_path(runtimeDir).enumerate_children(
          "standard::name",
          Gio.FileQueryInfoFlags.NONE,
          null,
        );
        let info;
        while ((info = dir.next_file(null))) {
          const name = info.get_name();
          if (name.startsWith("wayfire-wayland-") && name.endsWith(".socket")) {
            socketList.push(GLib.build_filenamev([runtimeDir, name]));
          }
        }
      } catch (e) {}
    }
    socketList.sort();

    const tmpSockets = [];
    try {
      const tmpDir = Gio.File.new_for_path("/tmp").enumerate_children(
        "standard::name",
        Gio.FileQueryInfoFlags.NONE,
        null,
      );
      let info;
      while ((info = tmpDir.next_file(null))) {
        const name = info.get_name();
        if (name.startsWith("wayfire-wayland-") && name.endsWith(".socket")) {
          tmpSockets.push(GLib.build_filenamev(["/tmp", name]));
        }
      }
    } catch (e) {}

    tmpSockets.sort();
    return socketList.concat(tmpSockets);
  }

  connectClient(socketName) {
    try {
      const client = new Gio.SocketClient();
      const address = Gio.UnixSocketAddress.new(socketName);
      this.connection = client.connect(address, null);

      this.input = new Gio.DataInputStream({
        base_stream: this.connection.get_input_stream(),
        byte_order: Gio.DataStreamByteOrder.LITTLE_ENDIAN,
      });
      this.output = new Gio.DataOutputStream({
        base_stream: this.connection.get_output_stream(),
        byte_order: Gio.DataStreamByteOrder.LITTLE_ENDIAN,
      });
    } catch (e) {
      throw new WayfireSocketError(
        `Connection to ${socketName} failed: ${e.message}`,
      );
    }
  }

  isConnected() {
    return this.connection !== null;
  }

  close() {
    if (this.connection) {
      try {
        this.connection.close(null);
      } catch (e) {}
      this.connection = null;
    }
  }

  readMessage() {
    let length;
    try {
      length = this.input.read_uint32(null);
    } catch (e) {
      throw new WayfireSocketError(`Socket read error (header): ${e.message}`);
    }

    if (length === 0) {
      throw new WayfireSocketError("Received empty 0-length message.");
    }

    let bodyBytes;
    try {
      bodyBytes = this.input.read_bytes(length, null);
    } catch (e) {
      throw new WayfireSocketError(`Socket read error (body): ${e.message}`);
    }

    if (!bodyBytes || bodyBytes.get_size() !== length) {
      throw new WayfireSocketError(
        "Failed to read full body, connection likely closed.",
      );
    }

    const text = ByteArray.toString(bodyBytes.toArray());
    let response;
    try {
      response = JSON.parse(text);
    } catch (e) {
      throw new WayfireSocketError(`Failed to parse JSON: ${e.message}`);
    }

    if ("error" in response && response.error === "No such method found!") {
      throw new WayfireSocketError(
        `Method ${response.method} is not available.`,
      );
    } else if ("error" in response) {
      throw new WayfireSocketError(response.error);
    }
    return response;
  }

  sendJson(msg) {
    if (!this.isConnected()) {
      throw new WayfireSocketError("Socket not connected");
    }
    if (!msg.method) {
      throw new WayfireSocketError("Malformed JSON request: missing method!");
    }

    const jsonString = JSON.stringify(msg);
    const payload = ByteArray.fromString(jsonString);
    const length = payload.length;

    const header = new Uint8Array([
      length & 0xff,
      (length >> 8) & 0xff,
      (length >> 16) & 0xff,
      (length >> 24) & 0xff,
    ]);

    try {
      this.output.write_all(header, null);
      this.output.write_all(payload, null);
      this.output.flush(null);
    } catch (e) {
      throw new WayfireSocketError(`Socket write error: ${e.message}`);
    }

    while (true) {
      const response = this.readMessage();
      if ("event" in response) {
        this.pendingEvents.push(response);
        continue;
      }
      return response;
    }
  }

  readNextEvent() {
    if (this.pendingEvents.length > 0) {
      return this.pendingEvents.shift();
    }
    return this.readMessage();
  }

  createHeadlessOutput(width, height) {
    const message = getMsgTemplate("wayfire/create-headless-output");
    message.data.width = width;
    message.data.height = height;
    return this.sendJson(message);
  }

  destroyHeadlessOutput(options = {}) {
    const { output_name, output_id } = options;
    if (output_name == null && output_id == null) {
      throw new WayfireSocketError(
        "Either output_name or output_id must be provided.",
      );
    }
    const message = getMsgTemplate("wayfire/destroy-headless-output");
    if (output_name != null) {
      message.data.output = output_name;
    } else {
      message.data["output-id"] = output_id;
    }
    return this.sendJson(message);
  }

  getConfiguration() {
    return this.sendJson(getMsgTemplate("wayfire/configuration"));
  }

  getKeyboardLayout() {
    return this.sendJson(getMsgTemplate("wayfire/get-keyboard-state"));
  }

  setKeyboardLayout(index) {
    const message = getMsgTemplate("wayfire/set-keyboard-state");
    message.data["layout-index"] = index;
    return this.sendJson(message);
  }

  registerBinding(binding, options = {}) {
    const {
      call_method,
      call_data,
      command,
      mode,
      exec_always = false,
    } = options;
    const message = getMsgTemplate("command/register-binding");
    message.data.binding = binding;
    message.data["exec-always"] = exec_always;

    if (mode && mode !== "press" && mode !== "normal") {
      message.data.mode = mode;
    }
    if (call_method != null) message.data["call-method"] = call_method;
    if (call_data != null) message.data["call-data"] = call_data;
    if (command != null) message.data.command = command;

    return this.sendJson(message);
  }

  unregisterBinding(binding_id) {
    const message = getMsgTemplate("command/unregister-binding");
    message.data["binding-id"] = binding_id;
    return this.sendJson(message);
  }

  clearBindings() {
    return this.sendJson(getMsgTemplate("command/clear-bindings"));
  }

  listConfigOptions() {
    return this.sendJson(getMsgTemplate("wayfire/list-config-options"));
  }

  getOptionValue(option) {
    const message = getMsgTemplate("wayfire/get-config-option");
    message.data.option = option;
    return this.sendJson(message);
  }

  setOptionValues(options) {
    const sanitized_options = {};
    for (const key in options) {
      const value = options[key];
      if (key.includes("/")) {
        sanitized_options[key] = value;
      } else if (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
      ) {
        for (const option_name in value) {
          sanitized_options[`${key}/${option_name}`] = value[option_name];
        }
      } else {
        sanitized_options[key] = value;
      }
    }
    const message = getMsgTemplate("wayfire/set-config-options");
    message.data = sanitized_options;
    return this.sendJson(message);
  }

  listMethods() {
    const query = getMsgTemplate("list-methods");
    const response = this.sendJson(query);
    return response.methods;
  }

  getOutput(output_id) {
    const message = getMsgTemplate("window-rules/output-info");
    message.data.id = output_id;
    return this.sendJson(message);
  }

  listOutputs() {
    return this.sendJson(getMsgTemplate("window-rules/list-outputs"));
  }

  listWsets() {
    return this.sendJson(getMsgTemplate("window-rules/list-wsets"));
  }

  wsetInfo(id) {
    const message = getMsgTemplate("window-rules/wset-info");
    message.data.id = id;
    return this.sendJson(message);
  }

  sendViewToWset(view_id, wset_index) {
    const message = getMsgTemplate("wsets/send-view-to-wset");
    message.data["view-id"] = view_id;
    message.data["wset-index"] = wset_index;
    return this.sendJson(message);
  }

  setOutputWset(output_id, wset_index) {
    const message = getMsgTemplate("wsets/set-output-wset");
    message.data["output-id"] = output_id;
    message.data["wset-index"] = wset_index;
    return this.sendJson(message);
  }

  watch(events = null) {
    const message = getMsgTemplate("window-rules/events/watch");
    if (events != null) {
      message.data.events = events;
    }
    return this.sendJson(message);
  }

  listViews(filter_mapped_toplevel = false) {
    const views = this.sendJson(getMsgTemplate("window-rules/list-views"));
    if (!views || !Array.isArray(views)) {
      return [];
    }
    if (filter_mapped_toplevel) {
      return views.filter(
        (v) =>
          v.mapped === true && v.role !== "desktop-environment" && v.pid !== -1,
      );
    }
    return views;
  }

  configureView(view_id, x, y, w, h, output_id = null) {
    const message = getMsgTemplate("window-rules/configure-view");
    message.data.id = view_id;
    message.data.geometry = geometryToJson(x, y, w, h);
    if (output_id != null) {
      message.data.output_id = output_id;
    }
    return this.sendJson(message);
  }

  assignSlot(view_id, slot) {
    const message = getMsgTemplate("grid/" + slot);
    message.data.view_id = view_id;
    return this.sendJson(message);
  }

  setFocus(view_id) {
    const message = getMsgTemplate("window-rules/focus-view");
    message.data.id = view_id;
    return this.sendJson(message);
  }

  getView(view_id) {
    const message = getMsgTemplate("window-rules/view-info");
    message.data.id = view_id;
    const response = this.sendJson(message);
    return response.info;
  }

  configureInputDevice(id, enabled) {
    const message = getMsgTemplate("input/configure-device");
    message.data.id = id;
    message.data.enabled = enabled;
    return this.sendJson(message);
  }

  closeView(view_id) {
    const message = getMsgTemplate("window-rules/close-view");
    message.data.id = view_id;
    return this.sendJson(message);
  }

  getFocusedView() {
    const message = getMsgTemplate("window-rules/get-focused-view");
    const response = this.sendJson(message);
    return response.info;
  }

  getFocusedOutput() {
    const message = getMsgTemplate("window-rules/get-focused-output");
    const response = this.sendJson(message);
    return response.info || response;
  }

  setViewFullscreen(view_id, state) {
    const message = getMsgTemplate("wm-actions/set-fullscreen");
    message.data.view_id = view_id;
    message.data.state = state;
    return this.sendJson(message);
  }

  toggleExpo() {
    return this.sendJson(getMsgTemplate("expo/toggle"));
  }

  setWorkspace(workspace_x, workspace_y, view_id = null, output_id = null) {
    let actual_output_id = output_id;
    if (actual_output_id == null) {
      const focused_output = this.getFocusedOutput();
      if (!focused_output || focused_output.id == null) {
        throw new WayfireSocketError("Could not determine focused output ID.");
      }
      actual_output_id = focused_output.id;
    }

    const message = getMsgTemplate("vswitch/set-workspace");
    message.data.x = workspace_x;
    message.data.y = workspace_y;
    message.data["output-id"] = actual_output_id;
    if (view_id != null) {
      message.data["view-id"] = view_id;
    }
    return this.sendJson(message);
  }

  sendViewToWorkspace(view_id, x, y) {
    const message = getMsgTemplate("vswitch/send-view");
    message.data.x = x;
    message.data.y = y;
    message.data["view-id"] = view_id;
    return this.sendJson(message);
  }

  toggleShowdesktop() {
    return this.sendJson(getMsgTemplate("wm-actions/toggle_showdesktop"));
  }

  setViewSticky(view_id, state) {
    const message = getMsgTemplate("wm-actions/set-sticky");
    message.data.view_id = view_id;
    message.data.state = state;
    return this.sendJson(message);
  }

  sendViewToBack(view_id, state) {
    const message = getMsgTemplate("wm-actions/send-to-back");
    message.data.view_id = view_id;
    message.data.state = state;
    return this.sendJson(message);
  }

  setViewMinimized(view_id, state) {
    const message = getMsgTemplate("wm-actions/set-minimized");
    message.data.view_id = view_id;
    message.data.state = state;
    return this.sendJson(message);
  }

  scaleToggle(output_id = null) {
    const message = getMsgTemplate("scale/toggle");
    if (output_id != null) {
      message.data["output-id"] = output_id;
    }
    this.sendJson(message);
    return true;
  }

  scaleToggleAll(output_id = null) {
    const message = getMsgTemplate("scale/toggle_all");
    if (output_id != null) {
      message.data["output-id"] = output_id;
    }
    this.sendJson(message);
    return true;
  }

  cubeActivate() {
    this.sendJson(getMsgTemplate("cube/activate"));
    return true;
  }

  cubeRotateLeft() {
    this.sendJson(getMsgTemplate("cube/rotate_left"));
    return true;
  }

  cubeRotateRight() {
    this.sendJson(getMsgTemplate("cube/rotate_right"));
    return true;
  }

  setViewAlwaysOnTop(view_id, always_on_top) {
    const message = getMsgTemplate("wm-actions/set-always-on-top");
    message.data.view_id = view_id;
    message.data.state = always_on_top;
    return this.sendJson(message);
  }

  setViewAlpha(view_id, alpha) {
    const message = getMsgTemplate("wf/alpha/set-view-alpha");
    message.data = {};
    message.data["view-id"] = view_id;
    message.data.alpha = alpha;
    return this.sendJson(message);
  }

  getViewAlpha(view_id) {
    const message = getMsgTemplate("wf/alpha/get-view-alpha");
    message.data["view-id"] = view_id;
    return this.sendJson(message);
  }

  listInputDevices() {
    return this.sendJson(getMsgTemplate("input/list-devices"));
  }

  getCursorPosition() {
    const message = getMsgTemplate("window-rules/get_cursor_position");
    const coord = this.sendJson(message);
    return { x: coord.pos.x, y: coord.pos.y };
  }

  getTilingLayout(wset, x, y) {
    const msg = getMsgTemplate("simple-tile/get-layout");
    msg.data["wset-index"] = wset;
    msg.data.workspace = { x: x, y: y };
    const response = this.sendJson(msg);
    return response.layout;
  }

  setTilingLayout(wset, x, y, layout) {
    const msg = getMsgTemplate("simple-tile/set-layout");
    msg.data["wset-index"] = wset;
    msg.data.workspace = { x: x, y: y };
    msg.data.layout = layout;
    return this.sendJson(msg);
  }

  setTilingMaximized(view_id, show_maximized) {
    const message = getMsgTemplate("simple-tile/set-show-maximized");
    message.data["view-id"] = view_id;
    message.data["show-maximized"] = show_maximized;
    return this.sendJson(message);
  }

  unblockViewMap(view_id) {
    const msg = getMsgTemplate("window-rules/unblock-map");
    msg.data.id = view_id;
    return this.sendJson(msg);
  }

  setViewProperty(view_id, property_name, property_value) {
    const msg = getMsgTemplate("window-rules/set-view-property");
    msg.data.id = view_id;
    msg.data.property = property_name;
    msg.data.value = property_value;
    return this.sendJson(msg);
  }
}

function main() {
  try {
    print("Attempting to connect (sync)...");
    const wf = new WayfireSocket({ allow_manual_search: true });
    print(`Connected to ${wf.socketName}`);

    const methods = wf.listMethods();
    print(`\nWayfire Methods (${methods.length}):`);
    print(JSON.stringify(methods.slice(0, 5), null, 2) + "...");

    const views = wf.listViews(true);
    print(`\nFiltered Toplevel Views (${views.length}):`);
    views.forEach((v) => print(`  - [${v.pid}] ${v.title}`));

    const pos = wf.getCursorPosition();
    print(`\nCursor position: ${pos.x}, ${pos.y}`);

    wf.close();
  } catch (e) {
    printerr(`\nError: ${e.message}`);
  }
}

main();
