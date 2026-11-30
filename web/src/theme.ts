const KEY = 'orbital:theme'

export function initTheme() {
  const saved = localStorage.getItem(KEY)
  const dark = saved ? saved === 'dark' : true
  apply(dark)
}

function apply(dark: boolean) {
  const el = document.documentElement
  el.classList.toggle('dark', dark)
  el.classList.toggle('light', !dark)
  el.dataset.theme = dark ? 'dark' : 'light'
}

export function toggleTheme() {
  const dark = !document.documentElement.classList.contains('dark')
  apply(dark)
  localStorage.setItem(KEY, dark ? 'dark' : 'light')
  window.dispatchEvent(new Event('themechange'))
}
