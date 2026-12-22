// Ultra-thin stateless forwarder for Cindy Desktop.
// Delegates 100% of tool execution to the shared cross-platform OB-Nano stdio MCP server.
cindy.onHostMessage(async function (msg) {
  if (!msg || msg.type !== 'tool-call') return;
  try {
    var rpc = await cindy.node.request({
      method: 'tools/call',
      params: { name: msg.tool, arguments: msg.args || {} },
      timeoutMs: 120000 // Cindy's upper limit for cindy.node.request
    });
    if (!rpc || !rpc.ok) {
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: (rpc && rpc.errorCode) || 'WORKER_UNAVAILABLE',
        message: (rpc && rpc.message) || 'OB-Nano worker unavailable'
      });
      return;
    }
    var res = rpc.result || {};
    if (res.isError) {
      var errObj = (res.structuredContent && res.structuredContent.error) || {};
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: errObj.code || 'TOOL_FAILED',
        message: errObj.message || 'Tool execution failed',
        result: res.structuredContent || res
      });
      return;
    }
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: true,
      result: res.structuredContent || res
    });
  } catch (err) {
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      errorCode: 'BRIDGE_ERROR',
      message: String((err && err.message) || err)
    });
  }
});
