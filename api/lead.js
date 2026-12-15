const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 минут
const RATE_LIMIT_MAX_REQUESTS = 4; // макс. заявок с одного IP за окно
const MIN_FILL_TIME_MS = 2500; // минимальное время заполнения формы (2.5 сек)

const ipHits = globalThis.__leadRateLimitMap || new Map();
globalThis.__leadRateLimitMap = ipHits;

export default async function handler(req, res) {
    if (req.method !== "POST") {
        return res.status(405).json({ ok: false, error: "Method Not Allowed" });
    }

    const clientIp = getClientIp(req);
    if (isRateLimited(clientIp)) {
        return res.status(429).json({
            ok: false,
            error: "Too many requests. Please try again later."
        });
    }

    const token = process.env.TG_BOT_TOKEN;
    const chatId = process.env.TG_CHAT_ID;

    if (!token || !chatId) {
        return res.status(500).json({ ok: false, error: "Missing TG_BOT_TOKEN or TG_CHAT_ID" });
    }

    const body = typeof req.body === "string" ? safeJsonParse(req.body) : req.body || {};
    const { name, phone, pallet, paymentMethod, orderType, message, lang, website, elapsedMs } = body;

    // 1. Honeypot: боты часто заполняют скрытое поле website
    if (typeof website === "string" && website.trim().length > 0) {
        // Возвращаем 200 OK, чтобы бот думал, что заявка прошла, но в Telegram ничего не шлём
        return res.status(200).json({ ok: true });
    }

    // 2. Слишком быстрая отправка (бот сабмитит мгновенно)
    const elapsed = Number(elapsedMs);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < MIN_FILL_TIME_MS) {
        return res.status(429).json({ ok: false, error: "Submission too fast" });
    }

    const cleanName = String(name || "").trim();
    const cleanPhone = String(phone || "").trim();

    if (cleanName.length < 2 || cleanName.length > 100 || cleanPhone.length < 6 || cleanPhone.length > 30) {
        return res.status(400).json({ ok: false, error: "Invalid name or phone" });
    }

    const header =
        orderType === "oferta_detaliczna"
            ? "🛍️ <b>TEST: Oferta detaliczna (BLIK / Przelew)</b>"
            : "📦 <b>Nowe zamówienie / Новый заказ!</b>";

    const text = [
        header,
        "",
        `👤 <b>Imię / Имя:</b> ${escapeHtml(cleanName)}`,
        `📞 <b>Telefon / Телефон:</b> ${escapeHtml(cleanPhone)}`,
        `🛒 <b>Pozycja / Позиция:</b> ${escapeHtml(String(pallet || "Nie wybrano").slice(0, 120))}`,
        `💳 <b>Płatność / Оплата:</b> ${escapeHtml(String(paymentMethod || "Nie dotyczy").slice(0, 80))}`,
        `🌐 <b>Język / Язык:</b> ${escapeHtml(String(lang || "pl").slice(0, 10).toUpperCase())}`,
        `💬 <b>Wiadomość / Сообщение:</b> ${escapeHtml(String(message || "").trim().slice(0, 1000) || "Brak / Нет")}`
    ].join("\n");

    try {
        const tgResponse = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                chat_id: chatId,
                text,
                parse_mode: "HTML",
                disable_web_page_preview: true
            })
        });

        const data = await tgResponse.json().catch(() => ({}));

        if (!tgResponse.ok || !data.ok) {
            return res.status(502).json({
                ok: false,
                error: data.description || "Telegram API error"
            });
        }

        return res.status(200).json({ ok: true });
    } catch (err) {
        console.error("Lead handler error:", err);
        return res.status(500).json({ ok: false, error: "Internal Server Error" });
    }
}

function getClientIp(req) {
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.length > 0) {
        return xff.split(",")[0].trim();
    }
    return req.socket?.remoteAddress || "unknown";
}

function isRateLimited(ip) {
    const now = Date.now();
    const timestamps = (ipHits.get(ip) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);

    if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
        ipHits.set(ip, timestamps);
        return true;
    }

    timestamps.push(now);
    ipHits.set(ip, timestamps);
    return false;
}

function escapeHtml(value) {
    return String(value).replace(/[<>&"]/g, (char) => {
        switch (char) {
            case "<":
                return "&lt;";
            case ">":
                return "&gt;";
            case "&":
                return "&amp;";
            case '"':
                return "&quot;";
            default:
                return char;
        }
    });
}

function safeJsonParse(raw) {
    try {
        return JSON.parse(raw);
    } catch {
        return {};
    }
}