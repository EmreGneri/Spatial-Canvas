import { dugme } from './tema';

/** Tam ekrana geç / çık. Açıkken sahnenin sağ üst köşesinde duran tek düğmedir (index.html · .tam-ekran-cik). */
export function TamEkranDugmesi({ acik, onClick }: { acik: boolean; onClick: () => void }) {
  const ad = acik ? 'tam ekrandan çık (Esc)' : 'tam ekran';
  return (
    <button type="button" className={acik ? 'tam-ekran-cik' : undefined} aria-label={ad} title={ad} onClick={onClick}
      style={{ ...dugme(), display: 'grid', placeItems: 'center', minWidth: acik ? 36 : 28, ...(acik ? { minHeight: 36 } : null) }}>
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={acik ? 'M5 1.5V5H1.5M9 1.5V5h3.5M5 12.5V9H1.5M9 12.5V9h3.5' : 'M1.5 5V1.5H5M9 1.5h3.5V5M12.5 9v3.5H9M5 12.5H1.5V9'} />
      </svg>
    </button>
  );
}
