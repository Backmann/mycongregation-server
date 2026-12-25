import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Gender } from '../../common/enums/gender.enum';
import { PublisherAppointment } from '../../common/enums/publisher-appointment.enum';
import { SpiritualStatus } from '../../common/enums/spiritual-status.enum';
import { PioneerType } from '../../common/enums/pioneer-type.enum';

export class CreatePublisherDto {
  // ---- Personal ----
  @IsString()
  @Length(1, 100)
  firstName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  middleName?: string;

  @IsString()
  @Length(1, 100)
  lastName!: string;

  @IsEnum(Gender)
  gender!: Gender;

  @IsOptional()
  @Transform(({ value }) =>
    value === '' || value === null ? undefined : value,
  )
  @IsDateString()
  birthDate?: string;

  // ---- Contacts ----
  @IsOptional()
  @IsString()
  @MaxLength(32)
  mobilePhone?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  address?: string;

  /** «Не показывать дом на карте участков» (R-75). */
  @IsOptional()
  @IsBoolean()
  homeOffMap?: boolean;

  // ---- Circumstances the annual report asks about ----
  @IsOptional()
  @IsBoolean()
  isDeaf?: boolean;

  @IsOptional()
  @IsBoolean()
  isBlind?: boolean;

  @IsOptional()
  @IsBoolean()
  isImprisoned?: boolean;

  // ---- Relations ----
  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsUUID()
  serviceGroupId?: string;

  // ---- Status flags ----
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  // ---- Spirituality ----
  @IsOptional()
  @IsEnum(PublisherAppointment)
  appointment?: PublisherAppointment;

  @IsOptional()
  @Transform(({ value }) =>
    value === '' || value === null ? undefined : value,
  )
  @IsDateString()
  baptismDate?: string;

  /**
   * In our congregation since (YYYY-MM-DD, any day of the month — kept as
   * its first day). Null: here for as long as our records go. Left out on
   * creating a card (an app that does not ask yet): this month.
   */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  memberSince?: string | null;

  @IsOptional()
  @IsEnum(SpiritualStatus)
  spiritualStatus?: SpiritualStatus;

  @IsOptional()
  @Transform(({ value }) =>
    value === '' || value === null ? undefined : value,
  )
  @IsDateString()
  ministryStartDate?: string;

  @IsOptional()
  @IsEnum(PioneerType)
  pioneerType?: PioneerType;

  @IsOptional()
  @Transform(({ value }) =>
    value === '' || value === null ? undefined : value,
  )
  @IsDateString()
  pioneerSince?: string;

  /**
   * A special pioneer's or missionary's hours a month: 100 (or null) is the
   * usual, 90 the other (Lionel, 30 October 2026).
   */
  @IsOptional()
  @IsIn([90, 100])
  pioneerMonthGoal?: number | null;

  @IsOptional()
  @IsString()
  notes?: string;

  // ---- Capabilities ----
  @IsOptional()
  @IsObject()
  capabilities?: Record<string, boolean>;

  /** Public talk outline numbers this brother gives (outgoing speaker). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @IsInt({ each: true })
  @Min(1, { each: true })
  // The catalogue takes outline numbers up to 999 (CreatePublicTalkDto):
  // a repertoire may hold any talk the catalogue may (1 December 2026).
  @Max(999, { each: true })
  publicTalkNumbers?: number[];
}
