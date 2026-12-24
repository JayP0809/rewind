package dev.rewind.organization;

import dev.rewind.platform.config.RequiresDatabase;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Creates and looks up organizations. Internal: no HTTP endpoint reaches it. */
@Service
@RequiresDatabase
public class OrganizationService {

  private final JdbcClient jdbc;

  public OrganizationService(JdbcClient jdbc) {
    this.jdbc = jdbc;
  }

  /** Creates an organization; the database trigger also creates its event stream. */
  @Transactional
  public OrganizationContext create(String slug, String displayName) {
    UUID id = UUID.randomUUID();
    jdbc.sql("insert into organization (id, slug, display_name) values (?, ?, ?)").params(id, slug, displayName).update();
    return new OrganizationContext(id, slug);
  }

  /** Server-side lookup by id. Callers must already have checked membership (see AccessService). */
  @Transactional(readOnly = true)
  public Optional<OrganizationContext> findById(UUID id) {
    return jdbc.sql("select slug from organization where id = ?").param(id).query(String.class).optional()
        .map(slug -> new OrganizationContext(id, slug));
  }

  @Transactional(readOnly = true)
  public Optional<OrganizationContext> findBySlug(String slug) {
    return jdbc.sql("select id from organization where slug = ?").param(slug).query(UUID.class).optional()
        .map(id -> new OrganizationContext(id, slug));
  }
}
