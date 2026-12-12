import { Transform, Type } from 'class-transformer';
import { queryBool } from '../../common/query-bool';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { EventType } from '../../common/enums/event-type.enum';
import { AssignmentStatus } from '../../common/enums/assignment-status.enum';

export class QueryAssignmentDto {
  /** Inclusive lower bound on weekStartDate (ISO date). */
  @IsOptional()
  @IsDateString()
  weekStart?: string;

  /** Exclusive upper bound on weekStartDate. */
  @IsOptional()
  @IsDateString()
  weekEnd?: string;

  // «special» has no lines here: its programme is its sheet (review of
  // R-12, 12 December 2026) — asked for, it answered 500, now 400.
  @IsOptional()
  @IsIn(Object.values(EventType).filter((t) => t !== EventType.SPECIAL))
  eventType?: EventType;

  @IsOptional()
  @IsEnum(AssignmentStatus)
  status?: AssignmentStatus;

  @IsOptional()
  @IsUUID()
  publisherId?: string;

  /** Filter by partKey (exact match). */
  @IsOptional()
  @IsString()
  partKey?: string;

  @IsOptional()
  @Transform(queryBool)
  @IsBoolean()
  includeRemoved?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}
