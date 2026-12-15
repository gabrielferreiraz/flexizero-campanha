// Tela offline: recarrega a página original (o service worker entrega esta tela no lugar dela enquanto não houver rede).
(() => {
  const tentar = () => location.reload();
  document.getElementById('retry').addEventListener('click', tentar);
  window.addEventListener('online', tentar);
})();
