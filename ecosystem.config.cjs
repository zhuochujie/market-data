module.exports = {
  apps: [
    {
      name: 'market-data',
      cwd: __dirname,
      script: 'dist/index.js',
      node_args: '--env-file-if-exists=.env',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
}
