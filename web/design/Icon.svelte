<script lang="ts" module>
  const paths: Record<string, string> = {
    overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    timeline: 'M3 5h14 M7 10h8 M11 15h10 M5 20h7',
    trends: 'M3 4v16h18 M6 15l4-5 4 2 6-7',
    flow: 'M2 16h3c3 0 3-10 6-10s3 12 6 12c2 0 3-6 5-6',
    hydration: 'M12 2s-7 8-7 13a7 7 0 0 0 14 0c0-5-7-13-7-13z M9 15a3 3 0 0 0 3 3',
    stool: 'M3 7l9-4 9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4',
    playground: 'M8 3h8 M10 3v6l-6 9a2 2 0 0 0 2 3h12a2 2 0 0 0 2-3l-6-9V3 M7 15h10',
    context: 'M6 6h12v12H6z M2 6h4 M2 18h4 M18 6h4 M18 18h4 M9 9h6v6H9z',
    glossary: 'M3 4h5c2 0 4 1 4 3 0-2 2-3 4-3h5v15h-5c-2 0-4 1-4 2-1-1-2-2-4-2H3z M12 7v14',
    menu: 'M3 5h18 M3 12h18 M3 19h18',
    close: 'M5 5l14 14 M19 5L5 19',
    system: 'M3 4h18v13H3z M12 17v3 M8 21h8',
    light: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5L19 19 M19 5l-1.5 1.5 M6.5 17.5L5 19',
    dark: 'M19.5 14.5A8 8 0 0 1 9.5 4.2 9 9 0 1 0 19.5 14.5z',
    terminal: 'M4 5h16v14H4z M7 9l3 3-3 3 M12 15h4',
    chevron: 'M9 5l7 7-7 7',
    info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 11v6 M12 7v.5',
  }
</script>
<script lang="ts">
  let { name, size = 18 }: { name: string; size?: number } = $props()
</script>
<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" aria-hidden="true"><path d={paths[name]} /></svg>
