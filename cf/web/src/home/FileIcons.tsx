// Dosya gezgini simgeleri: klasör için çizgi simge, dosya için uzantıya göre renkli etiket karosu.
// Renkler yalnız tokenlardan (pastel zemin + ink yazı); anlam rengin kendisinde değil, etiketin metninde.
import styles from './FileIcons.module.css';

type Group = 'code' | 'doc' | 'data' | 'style' | 'web' | 'plain';

const GROUPS: Record<Group, string> = {
  code: 'js mjs cjs jsx ts mts cts tsx vue svelte astro py rb go rs java kt kts swift c h cc cpp hpp cs php lua pl r sql sh bash zsh fish ps1 bat dart scala clj ex exs erl hs ml',
  doc: 'md markdown txt rst tex bib log',
  data: 'json jsonc json5 yaml yml toml ini cfg conf env csv tsv xml lock properties proto graphql gql prisma tf',
  style: 'css scss sass less',
  web: 'html htm svg',
  plain: '',
};
const BY_EXT = new Map<string, Group>(Object.entries(GROUPS).flatMap(([g, list]) => list.split(' ').filter(Boolean).map((e) => [e, g as Group] as const)));

export const extLabel = (name: string) => {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return { ext, group: BY_EXT.get(ext) ?? ('plain' as Group) };
};

export const FileIcon = ({ name }: { name: string }) => {
  const { ext, group } = extLabel(name);
  const label = (ext || name.replace(/^\./, '').slice(0, 3)).slice(0, 4).toUpperCase();
  return (
    <span className={`${styles.tile} ${styles[group]}`} aria-hidden="true">
      {label}
    </span>
  );
};

export const FolderIcon = () => (
  <span className={`${styles.tile} ${styles.folder}`} aria-hidden="true">
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h3.4l1.6 1.8H16a1.5 1.5 0 0 1 1.5 1.5v7.2A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5v-9Z" />
    </svg>
  </span>
);

export const TrashIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 6h12M8 6V4.5A.5.5 0 0 1 8.5 4h3a.5.5 0 0 1 .5.5V6m-6.5 0 .6 9a1 1 0 0 0 1 .9h5.8a1 1 0 0 0 1-.9l.6-9M8.5 9v4m3-4v4" />
  </svg>
);
