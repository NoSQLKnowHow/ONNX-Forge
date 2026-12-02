# vendor/

Put **Oracle's OML4Py client zip** here before building the image. It is not in the repository because it is Oracle's licensed
software; you download it yourself and accept Oracle's license on their site.

1. Open Oracle's OML4Py downloads page (Oracle Technology Network):
   <https://www.oracle.com/technetwork/database/database-technologies/python/machine-learning-for-python/downloads/index.html>
2. Accept the license agreement and choose **Oracle Machine Learning for Python Downloads (v2.1.1)**.
3. Download **Oracle Machine Learning for Python Client Install for Oracle AI Database on Linux 64 bit**. The file is named
   `oml4py-client-linux-x86_64-2.1.1.zip`.
4. Put the zip in this folder. **Do not unzip it.** The Docker build unzips it for you.
   (If you already unzipped it, that works too: the build also accepts the `client/` folder from inside the zip, placed here as
   `vendor/client/`.)

```
vendor/
  README.md
  oml4py-client-linux-x86_64-2.1.1.zip     <- you add this (or the unzipped client/ folder instead)
```

Check that it is the right file (it should list a `client/oml-2.1.1-cp313-cp313-linux_x86_64.whl`):

```bash
unzip -l vendor/oml4py-client-linux-x86_64-2.1.1.zip | grep whl
```

Zip and wheel files, and a `client/` folder, in this folder are ignored by git, so you cannot commit Oracle's software by accident. The build uses the zip
only in a throwaway build stage and never puts it in the final image.
