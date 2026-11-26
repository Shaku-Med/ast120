const KEY = 'orbital:theme'

export function initTheme() {
  const saved = localStorage.getItem(KEY)
  const dark = saved ? saved === 'dark' : true
  document.documentElement.classList.toggle('dark', dark)
}

export function toggleTheme() {
  const dark = !document.documentElement.classList.contains('dark')
  document.documentElement.classList.toggle('dark', dark)
  localStorage.setItem(KEY, dark ? 'dark' : 'light')
  window.dispatchEvent(new Event('themechange'))
}
