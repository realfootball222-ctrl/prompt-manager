// Модульная версия Firebase SDK (CDN Google)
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
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

// ВСТАВЬ СЮДА СВОЙ РАБОЧИЙ firebaseConfig ИЗ ЭТАПА 1
const firebaseConfig = {
  apiKey: "AIzaSyC3h9YbsWQSn8kvXHwjcAvijzzm4S6MAps",
  authDomain: "prompt-manager-2680b.firebaseapp.com",
  projectId: "prompt-manager-2680b",
  storageBucket: "prompt-manager-2680b.firebasestorage.app",
  messagingSenderId: "958890204516",
  appId: "1:958890204516:web:b531c2d2498bfd0cde6e71"
};

const app = initializeApp(firebaseConfig);

// Авторизация через Google
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

// Firestore с локальным офлайн-кэшем IndexedDB (работает сразу в нескольких вкладках)
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({
    tabManager: persistentMultipleTabManager()
  })
});

export function loginWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export function logoutUser() {
  return signOut(auth);
}

export function subscribeAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

// Живая подписка на коллекцию всех карт пользователя (users/{uid}/nodes)
export function subscribeNodes(uid, onData, onError) {
  const nodesRef = collection(db, "users", uid, "nodes");

  return onSnapshot(
    nodesRef,
    { includeMetadataChanges: true },
    (snapshot) => {
      const items = [];
      snapshot.forEach((docSnap) => {
        items.push({ id: docSnap.id, ...docSnap.data() });
      });

      // Сортируем от новых к старым по дате создания
      items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      onData({
        items,
        fromCache: snapshot.metadata.fromCache,
        hasPendingWrites: snapshot.metadata.hasPendingWrites
      });
    },
    onError
  );
}

// Живая подписка на коллекцию Инбокса (users/{uid}/inbox)
export function subscribeInbox(uid, onData, onError) {
  const inboxRef = collection(db, "users", uid, "inbox");

  return onSnapshot(
    inboxRef,
    (snapshot) => {
      const items = [];
      snapshot.forEach((docSnap) => {
        items.push({ id: docSnap.id, ...docSnap.data() });
      });
      items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      onData(items);
    },
    onError
  );
}

// Создать или обновить карту
export function saveNodeDoc(uid, node) {
  const ref = doc(db, "users", uid, "nodes", node.id);
  return setDoc(ref, node, { merge: true });
}

// Удалить карту по ID
export function deleteNodeDoc(uid, nodeId) {
  const ref = doc(db, "users", uid, "nodes", nodeId);
  return deleteDoc(ref);
}

// Создать или обновить запись Инбокса
export function saveInboxDoc(uid, item) {
  const ref = doc(db, "users", uid, "inbox", item.id);
  return setDoc(ref, item, { merge: true });
}

// Удалить запись Инбокса
export function deleteInboxDoc(uid, itemId) {
  const ref = doc(db, "users", uid, "inbox", itemId);
  return deleteDoc(ref);
}
