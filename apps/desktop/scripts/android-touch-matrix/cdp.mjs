const endpoint = process.env.DSSH_MATRIX_CDP_ENDPOINT;
const targets = await fetch("http://" + endpoint + "/json/list").then(r=>r.json());
const target = targets.find(x=>x.type==="page");
if (!target) throw Error("No debuggable page");
const socket = new WebSocket(target.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, "ws://" + endpoint));
const timeout = setTimeout(()=>{console.error("DevTools timed out");process.exit(1)}, 5000);
socket.onopen = () => socket.send(JSON.stringify({
  id: 1,
  method: "Runtime.evaluate",
  params: {expression: process.argv[2], returnByValue: true}
}));
socket.onmessage = ({data}) => {
  const response = JSON.parse(data);
  if (response.id !== 1) return;
  clearTimeout(timeout);
  const result = response.result;
  if (!result || result.exceptionDetails) {
    console.error(result?.exceptionDetails?.exception?.description ?? JSON.stringify(response));
    process.exit(1);
  }
  const value = result.result.value;
  console.log(typeof value==="string" ? value : JSON.stringify(value));
  socket.close();
};
socket.onerror=()=>process.exit(1);
