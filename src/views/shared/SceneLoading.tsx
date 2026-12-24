import styles from "./SceneLoading.module.css";

/** Shown while a heavy view (the 3D scene) downloads and builds. Fills its parent without moving anything. */
export function SceneLoading({ children }: { children: string }) {
  return (
    <div role="status" className={styles.wrap}>
      <p>{children}</p>
      <span className={styles.track} aria-hidden="true">
        <span className={styles.runner} />
      </span>
    </div>
  );
}
