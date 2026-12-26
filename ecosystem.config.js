module.exports = {
  apps: [
    {
      name: 'simpeg',
      script: 'dist/server.js',
      cwd: '/var/www/simpeg',
      instances: 1,
      exec_mode: 'fork',
      node_args: '--max-old-space-size=512',
      max_memory_restart: '600M',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        MAX_CONCURRENT_UPLOADS: 3,
      },
    },
  ],
};
