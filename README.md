```
npm install
npm run dev
```

启动前先在 `.env` 里填写：

```
TELEGRAM_BOT_TOKEN=你的机器人Token
PORT=3000
PRICES_API_URL=http://localhost:42069/stats/prices
```

```
open http://localhost:3000
```

PM2 启动：

```
npm run build
pm2 start ecosystem.config.cjs
```

查询交易量：

```
GET http://localhost:3000/stats/prices
```

该接口会请求 `.env` 里的 `PRICES_API_URL`，然后把返回结果里的 `data.totalSpaceAmount24h` 加上机器人维护的交易量调整值后返回。

Telegram 里输入和显示的调整数量都是普通单位，程序内部会自动转换成 wei 保存，最多支持 18 位小数。例如输入 `1.5`，内部会保存为 `1500000000000000000` wei。

Telegram webhook 地址：

```
https://你的公网域名/telegram/webhook
```

设置 webhook：

```
curl "https://api.telegram.org/bot你的机器人Token/setWebhook?url=https://你的公网域名/telegram/webhook"
```

程序只用内存变量保存交易量调整值，不使用数据库；服务重启后调整值会恢复为 0。
