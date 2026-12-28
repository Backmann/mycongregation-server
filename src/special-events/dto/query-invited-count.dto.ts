import { IsDateString, IsIn } from 'class-validator';
import { INVITE_ONLY_TYPES } from '../invitations';

export class QueryInvitedCountDto {
  @IsIn(Object.keys(INVITE_ONLY_TYPES))
  type!: string;

  @IsDateString()
  date!: string;
}
