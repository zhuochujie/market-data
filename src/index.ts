import { serve } from '@hono/node-server'
import { Hono } from 'hono'

const botToken = process.env.TELEGRAM_BOT_TOKEN
const telegramApiBaseUrl = botToken
  ? `https://api.telegram.org/bot${botToken}`
  : undefined
const pricesApiUrl =
  process.env.PRICES_API_URL ?? 'http://localhost:42069/stats/prices'
const telegramWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET
const authorizedTelegramUserIds = new Set(
  (process.env.AUTHORIZED_TELEGRAM_USER_IDS ?? '')
    .split(',')
    .map((userId) => userId.trim())
    .filter(Boolean),
)

const addVolumeButton = '增加交易量'
const reduceVolumeButton = '减少交易量'
const weiDecimals = 18n
const weiMultiplier = 10n ** weiDecimals

type PendingAction = 'increase' | 'decrease'

type TelegramUpdate = {
  update_id: number
  message?: TelegramMessage
}

type TelegramMessage = {
  message_id: number
  text?: string
  from?: {
    id: number
  }
  chat: {
    id: number
  }
}

type SendMessagePayload = {
  chat_id: number
  text: string
  reply_markup?: {
    keyboard: Array<Array<{ text: string }>>
    resize_keyboard: boolean
    one_time_keyboard: boolean
    is_persistent: boolean
  }
}

type PricesResponse = {
  success: boolean
  code: number
  data?: {
    totalSpaceAmount24h?: string
    [key: string]: unknown
  }
  message: string
  timestamp: number
  [key: string]: unknown
}

let tradeVolumeAdjustment = 0n
const pendingActions = new Map<number, PendingAction>()

const app = new Hono()

const persistentKeyboard = {
  keyboard: [[{ text: addVolumeButton }, { text: reduceVolumeButton }]],
  resize_keyboard: true,
  one_time_keyboard: false,
  is_persistent: true,
}

async function sendMessage(payload: SendMessagePayload) {
  if (!telegramApiBaseUrl) {
    console.warn('TELEGRAM_BOT_TOKEN is not set; skip sending message.')
    return
  }

  const response = await fetch(`${telegramApiBaseUrl}/sendMessage`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    const errorText = await response.text()
    console.error(`Telegram sendMessage failed: ${response.status} ${errorText}`)
  }
}

function parseAmountToWei(text: string) {
  const normalizedText = text.trim()
  const amountMatch = normalizedText.match(/^(\d+)(?:\.(\d{1,18})?)?$/)

  if (!amountMatch) {
    return undefined
  }

  const [, integerPart, fractionalPart = ''] = amountMatch
  const normalizedFractionalPart = fractionalPart.padEnd(Number(weiDecimals), '0')
  const amount =
    BigInt(integerPart) * weiMultiplier + BigInt(normalizedFractionalPart)

  if (amount <= 0n) {
    return undefined
  }

  return amount
}

function formatWeiToAmount(amount: bigint) {
  const isNegative = amount < 0n
  const absoluteAmount = isNegative ? -amount : amount
  const integerPart = absoluteAmount / weiMultiplier
  const fractionalPart = (absoluteAmount % weiMultiplier)
    .toString()
    .padStart(Number(weiDecimals), '0')
    .replace(/0+$/, '')

  return `${isNegative ? '-' : ''}${integerPart}${fractionalPart ? `.${fractionalPart}` : ''}`
}

function isAuthorized(message: TelegramMessage) {
  if (authorizedTelegramUserIds.size === 0) {
    return false
  }

  return message.from
    ? authorizedTelegramUserIds.has(message.from.id.toString())
    : false
}

function isTelegramWebhookRequestAuthorized(secretToken: string | undefined) {
  return Boolean(telegramWebhookSecret) && secretToken === telegramWebhookSecret
}

async function getPricesWithAdjustedTradeVolume() {
  const response = await fetch(pricesApiUrl)

  if (!response.ok) {
    throw new Error(`prices request failed: ${response.status}`)
  }

  const prices = (await response.json()) as PricesResponse
  const totalSpaceAmount24h = prices.data?.totalSpaceAmount24h

  if (typeof totalSpaceAmount24h !== 'string' || !/^-?\d+$/.test(totalSpaceAmount24h)) {
    throw new Error('prices response data.totalSpaceAmount24h is not an integer string')
  }

  return {
    ...prices,
    data: {
      ...prices.data,
      totalSpaceAmount24h: (
        BigInt(totalSpaceAmount24h) + tradeVolumeAdjustment
      ).toString(),
    },
  }
}

async function handleMessage(message: TelegramMessage) {
  const text = message.text?.trim()

  if (!text) {
    return
  }

  const chatId = message.chat.id
  const authorized = isAuthorized(message)

  if (text === '/start') {
    pendingActions.delete(chatId)

    if (!authorized) {
      await sendMessage({
        chat_id: chatId,
        text: '你没有权限调整交易量。',
      })
      return
    }

    await sendMessage({
      chat_id: chatId,
      text: `请选择操作。当前交易量调整值：${formatWeiToAmount(tradeVolumeAdjustment)}`,
      reply_markup: persistentKeyboard,
    })
    return
  }

  if (!authorized) {
    pendingActions.delete(chatId)
    await sendMessage({
      chat_id: chatId,
      text: '你没有权限调整交易量。',
    })
    return
  }

  if (text === addVolumeButton || text === reduceVolumeButton) {
    pendingActions.set(chatId, text === addVolumeButton ? 'increase' : 'decrease')
    await sendMessage({
      chat_id: chatId,
      text: '请输入数量：',
      reply_markup: persistentKeyboard,
    })
    return
  }

  const pendingAction = pendingActions.get(chatId)

  if (!pendingAction) {
    await sendMessage({
      chat_id: chatId,
      text: `请先点击「${addVolumeButton}」或「${reduceVolumeButton}」。当前交易量调整值：${formatWeiToAmount(tradeVolumeAdjustment)}`,
      reply_markup: persistentKeyboard,
    })
    return
  }

  const amount = parseAmountToWei(text)

  if (amount === undefined) {
    await sendMessage({
      chat_id: chatId,
      text: '数量必须是大于 0 的数字，最多支持 18 位小数，请重新输入：',
      reply_markup: persistentKeyboard,
    })
    return
  }

  tradeVolumeAdjustment =
    pendingAction === 'increase'
      ? tradeVolumeAdjustment + amount
      : tradeVolumeAdjustment - amount
  pendingActions.delete(chatId)

  await sendMessage({
    chat_id: chatId,
    text: `已${pendingAction === 'increase' ? '增加' : '减少'}调整值 ${formatWeiToAmount(amount)}。当前交易量调整值：${formatWeiToAmount(tradeVolumeAdjustment)}`,
    reply_markup: persistentKeyboard,
  })
}

app.get('/', (c) => {
  return c.json({
    ok: true,
  })
})

app.get('/stats/prices', async (c) => {
  try {
    return c.json(await getPricesWithAdjustedTradeVolume())
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'

    return c.json(
      {
        success: false,
        code: 502,
        data: null,
        message,
        timestamp: Date.now(),
      },
      502,
    )
  }
})

app.post('/telegram/webhook', async (c) => {
  if (!telegramWebhookSecret) {
    return c.json(
      {
        ok: false,
        message: 'TELEGRAM_WEBHOOK_SECRET is not configured',
      },
      500,
    )
  }

  if (
    !isTelegramWebhookRequestAuthorized(
      c.req.header('X-Telegram-Bot-Api-Secret-Token'),
    )
  ) {
    return c.json(
      {
        ok: false,
        message: 'Unauthorized webhook request',
      },
      401,
    )
  }

  const update = await c.req.json<TelegramUpdate>()

  if (update.message) {
    await handleMessage(update.message)
  }

  return c.json({ ok: true })
})

serve(
  {
    fetch: app.fetch,
    port: Number(process.env.PORT ?? 3000),
  },
  (info) => {
    console.log(`Server is running on http://localhost:${info.port}`)
  },
)
