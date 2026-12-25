import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';

import { ago, type Project } from './api';
import { RoleTag, VisibilityBadge } from './Bits';
import { CardArt, hueOf } from './CardArt';
import styles from './Home.module.css';

export const ProjectCard = ({ project, variant, onMenu }: { project: Project; variant: 'mine' | 'explore'; onMenu?: (x: number, y: number) => void }) => (
  <Link
    to={`/p/${project.id}`}
    className={styles.card}
    data-testid="project-card"
    style={{ '--hue': hueOf(project.id) } as CSSProperties}
    onPointerMove={(e) => {
      // Işık imleci izler (yalnız süs).
      const r = e.currentTarget.getBoundingClientRect();
      e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`);
      e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`);
    }}
    onContextMenu={
      onMenu
        ? (e) => {
            e.preventDefault();
            // Klavyeden (Menü tuşu / Shift+F10) gelince koordinat 0 olur: kartın köşesine aç.
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(e.clientX || r.left + 16, e.clientY || r.top + 16);
          }
        : undefined
    }
  >
    <div className={styles.cardArt}>
      <CardArt id={project.id} boards={project.boardCount} />
    </div>
    <div className={styles.cardHead}>
      <h3 className={styles.cardTitle}>{project.name}</h3>
      {variant === 'mine' ? <VisibilityBadge visibility={project.visibility} /> : null}
    </div>
    {project.description ? <p className={styles.cardDesc}>{project.description}</p> : null}
    <p className={styles.meta}>
      {variant === 'explore' ? `${project.owner.name} · ` : null}
      {project.boardCount} {project.boardCount === 1 ? 'board' : 'boards'} · updated {ago(project.updatedAt)}
    </p>
    <div className={styles.tags}>
      {variant === 'mine' && project.myRole ? <RoleTag role={project.myRole} /> : null}
      {project.joinStatus === 'pending' ? <span className={styles.roleTag}>Request pending</span> : null}
    </div>
  </Link>
);
