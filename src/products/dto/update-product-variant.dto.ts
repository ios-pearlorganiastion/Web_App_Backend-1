import { IntersectionType, PartialType } from '@nestjs/mapped-types';
import { CreateProductVariantDto } from './create-product-variant.dto';
import { ImageUpdateOptionsDto } from './image-update-options.dto';

export class UpdateProductVariantDto extends IntersectionType(
  PartialType(CreateProductVariantDto),
  ImageUpdateOptionsDto,
) { }
