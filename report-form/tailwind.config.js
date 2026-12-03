/** @type {import('tailwindcss').Config} */
// Colours of gdbop.bg: navy backgrounds (--navy-950 … --navy-600), gold accent
// (--gold #ffc83d), light text. `slate` is remapped to the navy scale so the
// form keeps its classes; `gdbop-blue` is the accent (gold here).
export default {
  content: ['./src/**/*.{jsx,js}', './worker/site/*.html'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Montserrat', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      colors: {
        slate: {
          50: '#f1f6ff', 100: '#e8effc', 200: '#c3d2ec', 300: '#a8bde3', 400: '#8ea6d3',
          500: '#6f89bb', 600: '#3e64a6', 700: '#2b5294', 800: '#1a417f', 900: '#123873', 950: '#0b2350',
        },
        'gdbop-blue': '#ffc83d',
        'gdbop-gold-light': '#ffdd6b',
        'gdbop-dark': '#103166',
        'gdbop-navy': '#0b2350',
        'police-blue': '#4f8cff',
        'police-red': '#ff6b5e',
      },
    },
  },
  plugins: [],
};
