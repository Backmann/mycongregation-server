import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GuideImage } from '../entities/guide-image.entity';
import { GuideImagesController } from './guide-images.controller';
import { GuideImagesService } from './guide-images.service';

@Module({
  imports: [TypeOrmModule.forFeature([GuideImage])],
  controllers: [GuideImagesController],
  providers: [GuideImagesService],
  exports: [GuideImagesService],
})
export class GuideImagesModule {}
