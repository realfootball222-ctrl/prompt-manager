// Импортируем стабильную модульную версию Firebase SDK напрямую с CDN Google
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  setDoc,
  getDoc
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

// ВСТАВЬ СЮДА СВОЙ КОНФИГ ИЗ FIREBASE (Шаг 2, пункт 7)
const firebaseConfig = {
  apiKey: "AIzaSyC3h9YbsWQSn8kvXHwjcAvijzzm4S6MAps",
  authDomain: "prompt-manager-2680b.firebaseapp.com",
  projectId: "prompt-manager-2680b",
  storageBucket: "prompt-manager-2680b.firebasestorage.app",
  messagingSenderId: "958890204516",
  appId: "1:958890204516:web:b531c2d2498bfd0cde6e71"
};

// Инициализируем приложение
const app = initializeApp(firebaseConfig);

// Инициализируем авторизацию через Google
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

// Инициализируем Firestore с локальным офлайн-кэшем (IndexedDB)
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({
    tabManager: persistentMultipleTabManager()
  })
});

// Вход через всплывающее окно (на GitHub Pages работает стабильнее, чем редирект)
export function loginWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

// Выход из аккаунта
export function logoutUser() {
  return signOut(auth);
}

// Подписка на смену статуса авторизации
export function subscribeAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

// Тестовая запись и чтение из твоей личной ветки users/{uid}/meta/connection
export async function testFirestoreSync(uid) {
  const ref = doc(db, "users", uid, "meta", "connection");
  const now = Date.now();

  await setDoc(
    ref,
    {
      lastPing: now,
      device: navigator.userAgent.slice(0, 80)
    },
    { merge: true }
  );

  const snap = await getDoc(ref);
  return snap.exists() ? snap.data() : null;
}
