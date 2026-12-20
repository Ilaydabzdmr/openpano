import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { ApiError, createProject, type Visibility } from './api';
import { TopBar } from './TopBar';
import { Home } from './Home';
import styles from './Project.module.css';

const OPTIONS: { value: Visibility; title: string; text: string }[] = [
  { value: 'private', title: 'Private', text: 'Only people you add can see it. Not listed in Explore.' },
  { value: 'public', title: 'Public', text: 'Anyone can view it; editing needs your approval.' },
];

/** `/yeni`: tek form. Masaüstünde ana sayfanın üstünde modal, mobilde tam sayfa (aynı bileşen, CSS ile). */
export const NewProject = () => {
  const navigate = useNavigate();
  const here = useLocation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('private');
  const [nameError, setNameError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const back = () => (here.key !== 'default' ? navigate(-1) : navigate('/'));

  useEffect(() => {
    document.title = 'New project · openpano';
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && back();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setNameError('');
    setFormError('');
    if (!name.trim()) {
      setNameError('Project name cannot be empty.');
      return;
    }
    setBusy(true);
    try {
      const p = await createProject({ name: name.trim(), description: description.trim(), visibility });
      navigate(`/p/${p.id}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setNameError('You already have a project with this name.');
      else if (err instanceof ApiError && err.status === 400) setNameError('Project name must be 1-60 characters.');
      else if (!(err instanceof ApiError && err.status === 429)) setFormError('Project could not be created. Try again.');
      setBusy(false);
    }
  };

  return (
    <>
      <div className={styles.behind} aria-hidden="true">
        <Home />
      </div>
      <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && back()}>
        <div className={styles.mobileBar}>
          <TopBar />
        </div>
        <form className={styles.dialog} onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="np-h" noValidate>
          <h1 id="np-h" className={styles.title}>
            Yeni proje
          </h1>
          {formError ? (
            <p className={styles.error} role="alert">
              {formError}
            </p>
          ) : null}
          <label className={styles.field}>
            Ad
            <input className={styles.input} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus aria-invalid={!!nameError} aria-describedby={nameError ? 'np-name-err' : undefined} />
          </label>
          {nameError ? (
            <p id="np-name-err" className={styles.error} role="alert">
              {nameError}
            </p>
          ) : null}
          <label className={styles.field}>
            Description (optional)
            <textarea className={styles.input} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={280} />
            <span className={styles.counter}>{description.length}/280</span>
          </label>
          <fieldset className={styles.choices}>
            <legend className={styles.legend}>Visibility</legend>
            {OPTIONS.map((o) => (
              <label key={o.value} className={styles.choice} data-checked={visibility === o.value}>
                <input type="radio" name="visibility" value={o.value} checked={visibility === o.value} onChange={() => setVisibility(o.value)} />
                <span>
                  <strong>{o.title}</strong>
                  <span className={styles.choiceText}>{o.text}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {visibility === 'public' ? <p className={styles.warn}>Anyone, including people who are not logged in, can read the boards in a public project.</p> : null}
          <div className={styles.footerBar}>
            <button type="button" className={styles.secondary} onClick={back}>
              Cancel
            </button>
            <button type="submit" className={styles.primary} disabled={busy}>
              {busy ? 'Creating...' : 'Create project'}
            </button>
          </div>
        </form>
      </div>
    </>
  );
};
