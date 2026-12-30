
"use strict";

/*
 OBEY KINCHI TRADING BOT
 Created by Cael Langat (Obey Kinchi)

 Demo + Real account support.
 This version connects, reads balances and streams market ticks.
 It does NOT place or buy trades automatically.
*/

const APP_ID = "33YEgeMEMABjNTsoZWwU5";
const API_BASE = "https://api.derivws.com";

const $ = (id) => document.getElementById(id);

let accounts = [];
let activeAccount = null;
let socket = null;
let connected = false;
let analysisRunning = false;
let currentSymbol = "1HZ10V";
let tickSubscription = null;
let tickCount = 0;
let lastDigit = null;
let digitCounts = Array(10).fill(0);
let reconnecting = false;

const markets = {
  R_10: { symbol: "1HZ10V", name: "Volatility 10 (1s)" },
  R_25: { symbol: "1HZ25V", name: "Volatility 25 (1s)" },
  R_50: { symbol: "1HZ50V", name: "Volatility 50 (1s)" },
  R_75: { symbol: "1HZ75V", name: "Volatility 75 (1s)" },
  R_100: { symbol: "1HZ100V", name: "Volatility 100 (1s)" }
};

function status(message, running = false) {
  const element = $("connectionStatus");
  element.textContent = message;
  element.classList.toggle("running", running);
}

function botStatus(message, running = false) {
  const element = $("botStatus");
  element.textContent = message;
  element.classList.toggle("running", running);
}

function showError(message) {
  status(message, false);
  console.error("[Obey Kinchi]", message);
}

function formatMoney(value, currency = "USD") {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "--";
  return `${amount.toFixed(2)} ${currency}`;
}

function getAccountList(result) {
  const possible = [
    result?.data?.accounts,
    result?.data,
    result?.accounts
  ];

  for (const item of possible) {
    if (Array.isArray(item)) return item;
  }

  return [];
}

function accountType(account) {
  const type = String(
    account.account_type ||
    account.type ||
    account.account_category ||
    ""
  ).toLowerCase();

  if (type.includes("demo") || type.includes("virtual")) return "demo";
  if (type.includes("real") || type.includes("financial")) return "real";

  if (account.is_virtual === true) return "demo";
  if (account.is_virtual === false) return "real";

  return "";
}

function accountId(account) {
  return account.account_id || account.id || account.loginid || "";
}

function addAccountSelector() {
  if ($("derivAccountSelect")) return;

  const mode = $("accountMode");
  const label = document.createElement("label");
  label.htmlFor = "derivAccountSelect";
  label.textContent = "Choose Deriv Account";

  const select = document.createElement("select");
  select.id = "derivAccountSelect";
  select.disabled = true;

  select.innerHTML = '<option value="">Connect to load accounts</option>';

  mode.insertAdjacentElement("afterend", label);
  label.insertAdjacentElement("afterend", select);

  select.addEventListener("change", () => {
    const chosen = accounts.find(
      account => accountId(account) === select.value
    );

    if (chosen) {
      activeAccount = chosen;
      $("accountInfo").textContent =
        `${chosen.account_id || chosen.id} · ${accountType(chosen)} account`;
    }
  });
}

function disconnect() {
  connected = false;
  analysisRunning = false;
  reconnecting = false;
  tickSubscription = null;

  if (socket) {
    try {
      socket.close();
    } catch (error) {
      console.warn(error);
    }
  }

  socket = null;
  activeAccount = null;

  $("startButton").disabled = true;
  $("balance").textContent = "$0.00";
  $("accountInfo").textContent = "Not connected";
  botStatus("Bot stopped — waiting for connection");
  status("Not connected");
}

async function apiRequest(path, token, method = "GET") {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Deriv-App-ID": APP_ID,
      "Content-Type": "application/json"
    }
  });

  let result;

  try {
    result = await response.json();
  } catch {
    throw new Error("Deriv returned an unreadable response.");
  }

  if (!response.ok) {
    const message =
      result?.errors?.[0]?.message ||
      result?.error?.message ||
      `Request failed (${response.status})`;

    throw new Error(message);
  }

  return result;
}

async function connectDeriv() {
  if (connected) disconnect();

  const token = $("accountToken").value.trim();
  const mode = $("accountMode").value;

  if (!token) {
    showError("Please enter your Deriv API token.");
    return;
  }

  if (mode === "real") {
    const approved = confirm(
      "You selected a REAL Deriv account.\n\n" +
      "This connection will read account information and market data. " +
      "This version does not place trades.\n\n" +
      "Continue with REAL account connection?"
    );

    if (!approved) return;
  }

  $("connectButton").disabled = true;
  status("Connecting to Deriv...");

  try {
    // Load both Demo and Real accounts associated with this token.
    const result = await apiRequest(
      "/trading/v1/options/accounts",
      token
    );

    accounts = getAccountList(result);

    const matchingAccounts = accounts.filter(
      account => accountType(account) === mode && accountId(account)
    );

    if (!matchingAccounts.length) {
      throw new Error(
        `No ${mode.toUpperCase()} Options account was returned. ` +
        "Check your token permissions and Deriv account."
      );
    }

    const select = $("derivAccountSelect");
    select.innerHTML = "";

    matchingAccounts.forEach(account => {
      const option = document.createElement("option");
      option.value = accountId(account);
      option.textContent =
        `${accountId(account)} · ${account.currency || "USD"}`;
      select.appendChild(option);
    });

    select.disabled = false;
    activeAccount = matchingAccounts[0];
    select.value = accountId(activeAccount);

    $("accountInfo").textContent =
      `${accountId(activeAccount)} · ${mode.toUpperCase()}`;

    // Obtain a short-lived authenticated WebSocket URL.
    const otpResult = await apiRequest(
      `/trading/v1/options/accounts/${encodeURIComponent(accountId(activeAccount))}/otp`,
      token,
      "POST"
    );

    const wsUrl = otpResult?.data?.url;

    if (!wsUrl) {
      throw new Error("Deriv did not return a WebSocket connection URL.");
    }

    if (!wsUrl.startsWith("wss://")) {
      throw new Error("Invalid secure WebSocket URL.");
    }

    socket = new WebSocket(wsUrl);

    socket.onopen = () => {
      connected = true;
      reconnecting = false;

      status(`${mode.toUpperCase()} ACCOUNT CONNECTED`, true);

      $("startButton").disabled = false;

      // Subscribe to the connected account balance.
      send({
        balance: 1,
        subscribe: 1,
        req_id: 100
      });

      // Subscribe to the selected market.
      subscribeMarket(currentSymbol);

      botStatus("Connected — analysis stopped");
    };

    socket.onmessage = event => {
      let data;

      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }

      if (data.error) {
        console.error("Deriv API:", data.error.message);
        botStatus(`API message: ${data.error.message}`);
        return;
      }

      if (data.msg_type === "balance" && data.balance) {
        const balance = data.balance;

        $("balance").textContent = formatMoney(
          balance.balance,
          balance.currency
        );
      }

      if (data.msg_type === "tick" && data.tick) {
        processTick(data.tick);
      }
    };

    socket.onerror = () => {
      showError("WebSocket connection error. Check your internet.");
    };

    socket.onclose = () => {
      connected = false;
      analysisRunning = false;
      $("startButton").disabled = true;
      status("Disconnected from Deriv");
      botStatus("Bot stopped — connection closed");
    };

  } catch (error) {
    disconnect();
    showError(error.message);
  } finally {
    $("connectButton").disabled = false;
  }
}

function send(payload) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return false;
  }

  socket.send(JSON.stringify(payload));
  return true;
}

function subscribeMarket(symbol) {
  if (!connected) return;

  if (tickSubscription) {
    send({ forget: tickSubscription });
    tickSubscription = null;
  }

  tickCount = 0;
  lastDigit = null;
  digitCounts = Array(10).fill(0);

  send({
    ticks: symbol,
    subscribe: 1,
    req_id: 200
  });

  $("tradeHistory").textContent =
    "Waiting for market ticks...";
}

function getLastDigit(quote, pipSize) {
  const decimals = Math.max(0, Number(pipSize) || 0);
  const fixed = Number(quote).toFixed(decimals);
  const digits = fixed.replace(".", "");
  return Number(digits.slice(-1));
}

function processTick(tick) {
  if (!tick || tick.quote === undefined) return;

  const digit = getLastDigit(tick.quote, tick.pip_size);

  if (!Number.isInteger(digit) || digit < 0 || digit > 9) return;

  tickCount++;
  lastDigit = digit;
  digitCounts[digit]++;

  const frequency = digitCounts.map(
    (count, index) => `${index}: ${count}`
  ).join(" | ");

  $("tradeHistory").textContent =
    `Market: ${currentSymbol}\n` +
    `Latest price: ${tick.quote}\n` +
    `Last digit: ${digit}\n` +
    `Ticks received: ${tickCount}\n` +
    `Digit counts: ${frequency}`;

  if (analysisRunning) {
    const type = $("strategy").value;
    let message = `Market analysis running · Last digit ${digit}`;

    if (type === "even_odd") {
      message += digit % 2 === 0 ? " · EVEN" : " · ODD";
    }

    if (type === "over_under") {
      const barrier = Number($("barrier").value);
      message += digit > barrier ? " · OVER" : " · UNDER";
    }

    if (type === "matches_differs") {
      const barrier = Number($("barrier").value);
      message += digit === barrier ? " · MATCH" : " · DIFFER";
    }

    if (type === "scalper") {
      message += " · Observe the next ticks";
    }

    botStatus(message, true);
  }
}

function startAnalysis() {
  if (!connected || !socket || socket.readyState !== WebSocket.OPEN) {
    botStatus("Connect your Deriv account first");
    return;
  }

  const stake = Number($("stake").value);
  const stopLoss = Number($("stopLoss").value);
  const takeProfit = Number($("takeProfit").value);

  if (
    !Number.isFinite(stake) || stake <= 0 ||
    !Number.isFinite(stopLoss) || stopLoss <= 0 ||
    !Number.isFinite(takeProfit) || takeProfit <= 0
  ) {
    botStatus("Check your stake and risk settings");
    return;
  }

  analysisRunning = true;
  botStatus("Market analysis running — NO automatic trades", true);
}

function stopAnalysis() {
  analysisRunning = false;
  botStatus("Analysis stopped — no new signals");
}

function setupMarketButtons() {
  document.querySelectorAll(".market").forEach(button => {
    button.addEventListener("click", () => {
      const market = markets[button.dataset.market];
      if (!market) return;

      document.querySelectorAll(".market").forEach(item => {
        item.classList.remove("active");
      });

      button.classList.add("active");
      currentSymbol = market.symbol;

      $("selectedMarket").textContent =
        `Selected market: ${market.name}`;

      if (connected) subscribeMarket(currentSymbol);
    });
  });
}

function setupEvents() {
  $("connectButton").addEventListener("click", connectDeriv);

  $("startButton").addEventListener("click", startAnalysis);
  $("stopButton").addEventListener("click", stopAnalysis);

  $("accountMode").addEventListener("change", () => {
    disconnect();

    accounts = [];
    const select = $("derivAccountSelect");

    if (select) {
      select.innerHTML =
        '<option value="">Connect to load accounts</option>';
      select.disabled = true;
    }

    $("accountToken").value = "";
    status("Choose your account and connect again");
  });

  setupMarketButtons();
}

function initialize() {
  addAccountSelector();
  setupEvents();

  status("Not connected");
  botStatus("Bot stopped — waiting for connection");

  $("startButton").disabled = true;
  $("totalPL").textContent = "$0.00";
  $("winRate").textContent = "0%";
  $("totalWins").textContent = "0";
  $("totalLosses").textContent = "0";
}

document.addEventListener("DOMContentLoaded", initialize);
