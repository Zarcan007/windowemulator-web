const form = document.querySelector("#launch-form");
const passwordInput = document.querySelector("#password");
const executableInput = document.querySelector("#executable");
const statusMessage = document.querySelector("#status");
const desktopPanel = document.querySelector("#desktop-panel");
const desktop = document.querySelector("#desktop");
const stopButton = document.querySelector("#stop-button");

let activeSession;

function setStatus(message) {
  statusMessage.textContent = message;
}

function authorization() {
  return `Basic ${btoa(`operator:${passwordInput.value}`)}`;
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      Authorization: authorization(),
      ...options.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Request failed (${response.status})`);
  }
  return body;
}

function showSession(session) {
  activeSession = session;
  desktop.src = session.consoleUrl;
  desktopPanel.hidden = false;
  setStatus("Session ready. The Windows app is starting.");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = executableInput.files[0];
  if (!file) return;

  const button = form.querySelector("button");
  button.disabled = true;
  setStatus("Uploading and starting the isolated container...");

  try {
    const data = new FormData();
    data.append("executable", file);
    showSession(await request("/api/sessions", { method: "POST", body: data }));
  } catch (error) {
    setStatus(error.message);
    if (error.message.includes("already running or starting")) {
      try {
        const { session } = await request("/api/session");
        if (session) {
          showSession(session);
          setStatus("Reconnected to the existing session.");
        }
      } catch {
        setStatus(error.message);
      }
    }
  } finally {
    button.disabled = false;
  }
});

stopButton.addEventListener("click", async () => {
  if (!activeSession) return;
  stopButton.disabled = true;
  try {
    await request(`/api/sessions/${activeSession.id}`, { method: "DELETE" });
    desktop.src = "about:blank";
    desktopPanel.hidden = true;
    activeSession = undefined;
    setStatus("Session stopped and temporary files removed.");
    executableInput.value = "";
  } catch (error) {
    setStatus(error.message);
  } finally {
    stopButton.disabled = false;
  }
});

setStatus("Enter the access password and choose an .exe file to start.");
