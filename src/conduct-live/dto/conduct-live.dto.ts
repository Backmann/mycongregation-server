import {
  IsBoolean,
  IsIn,
  Matches,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

/** A device's own id, as the app makes it (lib/device-id.ts). */
export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** A tap of the one who runs the meeting: its whole run, as the screen keeps it. */
export class WriteConductLiveDto {
  /** The Monday of the meeting's week. */
  @IsISO8601({ strict: true })
  weekStartDate!: string;

  /** The epoch the writer last heard; 0 before the meeting has a row. */
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  epoch!: number;

  @IsObject()
  state!: Record<string, unknown>;

  /** Which meeting (18 October 2026); none — the midweek one, as before. */
  @IsOptional()
  @IsIn(['midweek', 'weekend'])
  eventType?: 'midweek' | 'weekend';

  /** The device that taps (18 October 2026); none — an app from before. */
  @IsOptional()
  @Matches(DEVICE_ID_RE)
  deviceId?: string;

  /** A rehearsal (R-73): its own row, never the meeting's. */
  @IsOptional()
  @IsBoolean()
  practice?: boolean;
}

/** Whether the guest speaker stays for the closing prayer (R-87). */
export class GuestStaysDto {
  /** The Monday of the meeting's week. */
  @IsISO8601({ strict: true })
  weekStartDate!: string;

  /** He stays, he leaves; null — not known after all. */
  @ValidateIf((o: GuestStaysDto) => o.stays !== null)
  @IsBoolean()
  stays!: boolean | null;

  /** The guest the asker had before him (common/closing-prayer.ts, guestKeyOf). */
  @IsString()
  @MaxLength(80)
  about!: string;
}

/** Take the meeting over — optionally with the taker's own run. */
export class TakeConductLiveDto {
  @IsISO8601({ strict: true })
  weekStartDate!: string;

  /**
   * A FIRST TAP over a row in which the meeting is not begun (R-84): the
   * row's `updatedAt` as the taker last saw it. If the row has changed since
   * — somebody began meanwhile — the take is refused. Absent: «Взять
   * ведение», said and confirmed by a person, which always takes.
   */
  @IsOptional()
  @IsISO8601({ strict: true })
  seenUpdatedAt?: string;

  @IsOptional()
  @IsObject()
  state?: Record<string, unknown>;

  /** Which meeting (18 October 2026); none — the midweek one, as before. */
  @IsOptional()
  @IsIn(['midweek', 'weekend'])
  eventType?: 'midweek' | 'weekend';

  /** The device that taps (18 October 2026); none — an app from before. */
  @IsOptional()
  @Matches(DEVICE_ID_RE)
  deviceId?: string;

  /** A rehearsal (R-73): its own row, never the meeting's. */
  @IsOptional()
  @IsBoolean()
  practice?: boolean;
}
