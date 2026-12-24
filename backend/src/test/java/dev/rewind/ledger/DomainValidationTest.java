package dev.rewind.ledger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import dev.rewind.catalog.InventoryScope;
import dev.rewind.catalog.PositionRef;
import dev.rewind.history.Boundary;
import dev.rewind.history.InvalidBoundaryException;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** Validation of the Java domain types, before anything reaches the database. */
class DomainValidationTest {

  static final PositionRef BEAMS = new PositionRef("rtm", "STO-B", "SKU-20193");
  static final Instant AT = Instant.parse("2026-11-30T14:04:51Z");

  @ParameterizedTest
  @CsvSource({
      "OPENING_BALANCE,0,true", "OPENING_BALANCE,520,true", "OPENING_BALANCE,-1,false",
      "RECEIPT,120,true", "RECEIPT,0,false", "RECEIPT,-5,false",
      "TRANSFER_IN,60,true", "TRANSFER_IN,-60,false",
      "SALE,-40,true", "SALE,40,false", "TRANSFER_OUT,-60,true", "TRANSFER_OUT,60,false",
      "ADJUSTMENT,-86,true", "ADJUSTMENT,12,true", "ADJUSTMENT,0,false",
      "COMPENSATION,86,true", "COMPENSATION,0,false"})
  void eachEventTypeAcceptsOnlyItsSign(EventType type, int quantity, boolean accepted) {
    assertThat(type.accepts(quantity)).isEqualTo(accepted);
  }

  @Test
  void eventsAreValidatedOnConstruction() {
    assertThatThrownBy(() -> NewInventoryEvent.movement("TX-1", EventType.SALE, BEAMS, 5, "SO-1", AT, null)).hasMessageContaining("does not accept");
    assertThatThrownBy(() -> NewInventoryEvent.movement("TX 1", EventType.SALE, BEAMS, -5, "SO-1", AT, null)).hasMessageContaining("transactionId");
    assertThatThrownBy(() -> NewInventoryEvent.movement("TX-1", EventType.SALE, BEAMS, -5, null, AT, null)).isInstanceOf(NullPointerException.class);
    assertThatThrownBy(() -> NewInventoryEvent.movement("TX-1", EventType.ADJUSTMENT, BEAMS, 2_000_000, "ADJ-1", AT, null)).hasMessageContaining("outside");
    assertThatThrownBy(() -> NewInventoryEvent.movement("TX-1", EventType.COMPENSATION, BEAMS, 86, "RCV-1", AT, null)).hasMessageContaining("compensatesTransactionId");
    assertThatThrownBy(() -> new NewInventoryEvent("TX-1", EventType.SALE, BEAMS, -5, "SO-1", AT, null, null, "TX-0")).hasMessageContaining("only for");
    assertThatThrownBy(() -> NewInventoryEvent.movement("TX-1", EventType.SALE, BEAMS, -5, "SO-1", AT, "x".repeat(121))).hasMessageContaining("reportedActor");
  }

  @Test
  void openingBalancesNeedNoDocumentAndZeroIsAKnownQuantity() {
    var opening = NewInventoryEvent.opening("OPEN-1", BEAMS, 0, AT);
    assertThat(opening.quantity()).isZero();
    assertThat(opening.documentRef()).isNull();
  }

  @Test
  void timesAreKeptAtDatabasePrecision() {
    var event = NewInventoryEvent.movement("TX-1", EventType.SALE, BEAMS, -1, "SO-1", Instant.parse("2026-11-30T14:04:51.123456789Z"), null);
    assertThat(event.occurredAt()).isEqualTo(Instant.parse("2026-11-30T14:04:51.123456Z"));
  }

  @Test
  void positionAndScopeCodesAreValidated() {
    assertThatThrownBy(() -> new PositionRef("Rotterdam", "STO-B", "SKU-20193")).hasMessageContaining("facility");
    assertThatThrownBy(() -> new PositionRef("rtm", "sto-b", "SKU-20193")).hasMessageContaining("zone");
    assertThatThrownBy(() -> new PositionRef("rtm", "STO-B", "sku 1")).hasMessageContaining("sku");
    assertThatThrownBy(() -> new InventoryScope("rtm", null, "'; drop table x; --")).hasMessageContaining("sku");
    assertThat(InventoryScope.of(BEAMS)).isEqualTo(new InventoryScope("rtm", "STO-B", "SKU-20193"));
  }

  @Test
  void aSequenceBoundaryCannotBeNegative() {
    assertThatThrownBy(() -> new Boundary.AtSequence(-1)).isInstanceOf(InvalidBoundaryException.class);
  }

  @Test
  void unknownBalancesStayUnknown() {
    assertThat(new PositionBalance(1, BEAMS, null, -40, 3, 2).quantity()).isNull();
    assertThat(new PositionBalance(1, BEAMS, 0L, -40, 3, 3).quantity()).isEqualTo(-40L);
  }
}
