// PM2 config. Keep ONE instance: the waiting queue lives in memory.
// (Cluster mode would split users into separate queues.)
module.exports = {
  apps: [{
    name: "oporichito",
    script: "server.js",
    instances: 1,
    exec_mode: "fork",
    node_args: "--max-old-space-size=1024",
    max_memory_restart: "1200M",
    kill_timeout: 5000,
    env: { NODE_ENV: "production" },
  }],
};
