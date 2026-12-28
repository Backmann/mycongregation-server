import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  IsUUID,
  ValidateIf,
  Matches,
} from 'class-validator';
import {
  MEETING_MODES,
  type MeetingMode,
} from '../../entities/special-event.entity';

export class UpdateSpecialEventDto {
  /**
   * «Сообщить всем об этой правке»: a new name, note or programme link is
   * told as well. The days, hours and place are told without asking.
   */
  @IsOptional()
  @IsBoolean()
  tell?: boolean;

  /** A campaign only: auxiliary pioneers may take 15 hours in its months. */
  @IsOptional()
  @IsBoolean()
  auxReducedHours?: boolean;

  // Left out is fine; sent as null is not — every event has a title and a
  // date. (IsOptional would let a null through and blank the row.)
  @ValidateIf((o: UpdateSpecialEventDto) => o.title !== undefined)
  @IsString()
  @Length(1, 255)
  title?: string;

  @IsOptional()
  @IsString()
  @Length(1, 50)
  type?: string | null;

  @ValidateIf((o: UpdateSpecialEventDto) => o.date !== undefined)
  @IsDateString()
  date?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string | null;

  @IsOptional()
  @IsString()
  @Length(1, 50)
  time?: string | null;

  @IsOptional()
  @IsString()
  @Length(0, 5)
  timeEnd?: string | null;

  @IsOptional()
  @IsString()
  address?: string | null;

  /**
   * Somewhere other than the hall; with no address: «место уточняется».
   * The Memorial only. A yes or a no — null is refused, not saved.
   */
  @ValidateIf((_, v) => v !== undefined)
  @IsBoolean()
  elsewhere?: boolean;

  @IsOptional()
  @IsString()
  mapUrl?: string | null;

  @IsOptional()
  @IsString()
  programUrl?: string | null;

  @IsOptional()
  @IsString()
  note?: string | null;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  coFirstName?: string | null;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  coLastName?: string | null;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  coWifeName?: string | null;

  /** Circuit-overseer visit only: his wife comes on this visit. */
  @IsOptional()
  @IsBoolean()
  coWifeComes?: boolean;

  @IsOptional()
  @IsIn(['overseer', 'substitute'])
  coRole?: string;

  @IsOptional()
  @IsString()
  @Length(1, 2000)
  coAccommodationAddress?: string | null;

  @IsOptional()
  @IsUUID()
  coAccommodationPublisherId?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(7)
  coMidweekDow?: number;

  @IsOptional()
  @IsBoolean()
  replacesMeeting?: boolean;

  /** Как идёт встреча в день события; см. SpecialEvent.meetingMode. */
  @IsOptional()
  @IsIn(MEETING_MODES)
  meetingMode?: MeetingMode;

  @IsOptional()
  @IsString()
  @Length(0, 500)
  meetingNote?: string | null;

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  meetingTime?: string | null;

  @IsOptional()
  @IsString()
  @Length(0, 500)
  meetingAddress?: string | null;
}
