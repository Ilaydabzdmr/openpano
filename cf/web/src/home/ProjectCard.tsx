import { Link } from 'react-router-dom';

import { ago, type Project } from './api';
import { RoleTag, VisibilityBadge } from './Bits';
import styles from './Home.module.css';

export const ProjectCard = ({ project, variant }: { project: Project; variant: 'mine' | 'explore' }) => (
  <Link to={`/p/${project.id}`} className={styles.card} data-testid="project-card">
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
