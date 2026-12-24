package dev.rewind.catalog;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Types;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import org.springframework.jdbc.core.SqlParameterValue;

/** Small JDBC helpers shared by the persistence services. */
public final class Sql {

  /** Joins an inventory position p to its facility f, zone z and product pr within the same organization. */
  public static final String POSITION_JOINS = """
      join facility f on f.organization_id = p.organization_id and f.id = p.facility_id
      join zone z on z.organization_id = p.organization_id and z.id = p.zone_id
      join product pr on pr.organization_id = p.organization_id and pr.id = p.product_id""";

  private Sql() {}

  public static SqlParameterValue timestamp(Instant instant) {
    return new SqlParameterValue(Types.TIMESTAMP_WITH_TIMEZONE, instant == null ? null : OffsetDateTime.ofInstant(instant, ZoneOffset.UTC));
  }

  public static Instant instant(ResultSet rs, String column) throws SQLException {
    OffsetDateTime value = rs.getObject(column, OffsetDateTime.class);
    return value == null ? null : value.toInstant();
  }

  public static Long nullableLong(ResultSet rs, String column) throws SQLException {
    long value = rs.getLong(column);
    return rs.wasNull() ? null : value;
  }

  public static PositionRef position(ResultSet rs) throws SQLException {
    return new PositionRef(rs.getString("facility"), rs.getString("zone"), rs.getString("sku"));
  }
}
