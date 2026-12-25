import {
  loginWithGoogle,
  logoutUser,
  subscribeAuth,
  testFirestoreSync
} from "./firebase.js";

// Элементы интерфейса
const loaderEl = document.getElementById("loader");
const authView = document.getElementById("auth-view");
const appView = document.getElementById("app-view");
const authErrorEl = document.getElementById("auth-error");

const btnLogin = document.getElementById("btn-login");
const btnLogout = document.getElementById("btn-logout");
const btnPing = document.getElementById("btn-ping");

const userAvatar = document.getElementById("user-avatar");
const userName = document.getElementById("user-name");
const userEmail = document.getElementById("user-email");

const syncDot = document.getElementById("sync-dot");
const syncText = document.getElementById("sync-text");
const syncDetails = document.getElementById("sync-details");

let currentUser = null;

// Показать ошибку на экране входа
function showAuthError(message) {
  authErrorEl.textContent = message;
  authErrorEl.classList.remove("hidden");
}

// Обновить индикатор статуса БД
function setSyncStatus(state, title, details = "") {
  syncDot.className = `dot dot-${state}`; // pending | ok | err
  syncText.textContent = title;
  syncDetails.textContent = details;
}

// Проверка реальной записи и чтения в Firestore
async function runConnectionTest(uid) {
  setSyncStatus("pending", "Проверка связи с Firestore...", "Пробуем записать и прочитать тестовый документ");

  try {
    const data = await testFirestoreSync(uid);
    const timeStr = new Date(data.lastPing).toLocaleTimeString("ru-RU");
    setSyncStatus(
      "ok",
      "Синхронизация: OK",
      `Запись и чтение в users/${uid.slice(0, 8)}... прошли успешно (${timeStr})`
    );
  } catch (err) {
    console.error("Ошибка Firestore:", err);
    if (err.code === "permission-denied") {
      setSyncStatus(
        "err",
        "Доступ запрещён (Security Rules)",
        "База отклонила запрос. Проверь, совпадает ли твой Gmail в правилах Firestore Rules."
      );
    } else {
      setSyncStatus("err", "Ошибка подключения к БД", `${err.code || ""}: ${err.message}`);
    }
  }
}

// Кнопка входа
btnLogin.addEventListener("click", async () => {
  authErrorEl.classList.add("hidden");
  btnLogin.disabled = true;
  btnLogin.textContent = "Открываем окно Google...";

  try {
    await loginWithGoogle();
  } catch (err) {
    console.error("Ошибка авторизации:", err);
    if (err.code === "auth/unauthorized-domain") {
      showAuthError("Домен не добавлен в Firebase! Зайди в Authentication → Settings → Authorized domains и добавь свой домен github.io.");
    } else if (err.code === "auth/popup-closed-by-user") {
      showAuthError("Окно входа было закрыто до завершения авторизации.");
    } else {
      showAuthError(`Ошибка входа: ${err.code || err.message}`);
    }
  } finally {
    btnLogin.disabled = false;
    btnLogin.textContent = "Войти через Google";
  }
});

// Кнопка повторного теста БД
btnPing.addEventListener("click", () => {
  if (currentUser) {
    runConnectionTest(currentUser.uid);
  }
});

// Кнопка выхода
btnLogout.addEventListener("click", async () => {
  await logoutUser();
});

// Отслеживаем состояние сессии пользователя
subscribeAuth((user) => {
  loaderEl.classList.add("hidden");
  currentUser = user;

  if (user) {
    // Пользователь вошёл
    authView.classList.add("hidden");
    appView.classList.remove("hidden");

    userAvatar.src = user.photoURL || "";
    userAvatar.classList.toggle("hidden", !user.photoURL);
    userName.textContent = user.displayName || "Пользователь";
    userEmail.textContent = user.email || "";

    runConnectionTest(user.uid);
  } else {
    // Пользователь не вошёл
    appView.classList.add("hidden");
    authView.classList.remove("hidden");
  }
});
